// The decision after failed review rounds (SKILL.md rule 8): which actions the evidence allows, and the decider's pick
// among them. The decider is a decision service (TypeSafe or OpenAI Decisions) or a command; "owner" never reaches here.
import { readFileSync, realpathSync, statSync } from "node:fs";
import { resolve, sep } from "node:path";
import { spawnSync } from "node:child_process";
import { controls, controlProblem, parseData } from "./checks.ts";
import { readKey } from "./config.ts";
import type { Stage } from "./roster.ts";

const actions = {
	recheck: "Ask the reviewers once about the one proposed plan passage. Their verdict still decides the diff.",
	review: "Use the specific checked repair or new evidence. Have the reviewers verify it once.",
	narrow: "Use a smaller repair or remove unneeded work, then review once. The same promised outcomes still hold.",
	followup: "Track optional work separately. Review the remaining change once, including any required repair.",
	implement: "Build the settled plan. The failing case already has a specified answer. The reviewers can check the remaining details on the actual code.",
	owner: "Ask the owner. A promised outcome must change, a product choice remains, or there is no checked way forward.",
};
const handoffKinds = ["diff-proof", "test", "fixture", "existing-query"];
const kinds = ["repair", ...handoffKinds, "optional", "owner", "private"];
const short = (s: unknown) => typeof s === "string" && !!s.trim() && s.length <= 1600;
type RepairCase = { input: string; at: string; before: string; expected: string };

export function repairCase(issue: string): RepairCase | undefined {
	const lines = issue.split("\n");
	const index = lines.findIndex(line => /^Repair case:/i.test(line));
	if (index < 0 || lines.slice(index + 1).some(line => /^Repair case:/i.test(line))) return;
	let fence = "";
	for (const prior of lines.slice(0, index)) {
		const mark = prior.trimStart().match(/^(`{3,}|~{3,})(.*)$/);
		if (mark && !fence) fence = mark[1];
		else if (mark && mark[1].startsWith(fence) && !mark[2].trim()) fence = "";
	}
	if (fence) return;
	const line = lines[index];
	const json = line.slice(line.indexOf(":") + 1).trim();
	try {
		const value = JSON.parse(json);
		const fields = ["input", "at", "before", "expected"];
		// JSON.parse accepts duplicate keys. Count separators outside strings as well.
		if (json.replace(/"(?:\\.|[^"\\])*"/g, "").split(":").length !== 5 ||
			!value || Object.keys(value).length !== 4 || !fields.every(key => short(value[key])) ||
			value.before.trim() === value.expected.trim()) return;
		return value;
	} catch { return; }
}
type Example = { before?: string; input: string; expected: string; observed?: string; result?: { file: string; path: string[] } };
type Checks = { at?: string; reference: string; original: Example; neighbor: Example; challenges?: ReturnType<typeof controls> };
type Finding = { issue: string; kind: string; evidence: string; next: string; checks?: Checks; smallerChecks?: Checks };
function checkProblem(issue: string, pair?: Checks): string | undefined {
	if (!pair || !short(pair.reference)) return "supply the local check reference";
	const source = repairCase(issue);
	if (!source) return "the saved reviewer finding needs one Repair case line";
	if (pair.at !== source.at || pair.original?.input !== source.input || pair.original.before !== source.before ||
		pair.original.expected !== source.expected) return "check the original input, decision and outcomes named by the reviewer";
	for (const which of ["original", "neighbor"] as const) {
		const sample = pair[which];
		if (!sample || !short(sample.input)) return `${which}: supply the input`;
		if (!short(sample.expected)) return `${which}: supply the expected result`;
		if (!short(sample.observed)) return `${which}: supply the observed result from the check`;
		if (sample.observed !== sample.expected)
			return `${which}: expected ${JSON.stringify(sample.expected)}, observed ${JSON.stringify(sample.observed)}`;
	}
	if (pair.original.input.trim() === pair.neighbor.input.trim()) return "neighbor: use a different input";
	return controlProblem(source.at, pair.challenges);
}
const checked = (issue: string, pair?: Checks) => !checkProblem(issue, pair);

export function repairProblem(findings: CapPacket["findings"]) {
	for (const [id, item] of Object.entries(findings)) {
		if (item.kind === "optional") continue;
		const why = checkProblem(item.issue, item.checks);
		if (why) return `${id} ${why}. Read or rerun the source check and record its actual result before retrying.`;
	}
}
function sameCases(a: Checks, b: Checks) {
	return JSON.stringify(a.challenges) === JSON.stringify(b.challenges) &&
		(["original", "neighbor"] as const).every(k => a[k].input === b[k].input && a[k].expected === b[k].expected);
}
export type CapPacket = {
	version?: string;
	promise: string;
	previous: string;
	smallerFix?: string;
	findings: Record<string, Finding>;
};

// A replay check reads its actual string from a JSON artifact under the delivery's scratch directory.
function readResults(findings: CapPacket["findings"], directory = ".shepherd/tmp") {
	const files = new Map<string, unknown>();
	for (const [id, finding] of Object.entries(findings)) {
		if (finding.kind === "optional") continue;
		for (const key of ["checks", "smallerChecks"] as const) {
			const pair = finding[key];
			for (const which of ["original", "neighbor"] as const) {
				const sample = pair?.[which];
				if (!sample || sample.result === undefined) continue;
				try {
					const source = sample.result;
					if (!source || !short(source.file) || !source.file.endsWith(".json") || !Array.isArray(source.path)
						|| !source.path.length || !source.path.every(short)) throw new Error();
					const root = realpathSync(directory);
					const file = realpathSync(resolve(root, source.file));
					if (!file.startsWith(root + sep)) throw new Error();
					if (!files.has(file)) {
						const stat = statSync(file);
						if (!stat.isFile() || stat.size > 4 * 1024 * 1024) throw new Error();
						files.set(file, parseData(readFileSync(file, "utf8")));
					}
					let value = files.get(file);
					for (const key of source.path) {
						if (!value || typeof value !== "object" || !Object.hasOwn(value, key)) throw new Error();
						value = (value as Record<string, unknown>)[key];
					}
					if (typeof value !== "string" || !short(value)) throw new Error();
					sample.observed = value;
				} catch {
					if (key === "smallerChecks") { delete finding.smallerChecks; break; }
					throw new Error(`${id} ${which}: cannot read the result. Check the scratch JSON file and its path to a short string, or rerun the source check.`);
				}
			}
		}
	}
	return files;
}

// A second solution needs two independent probes of the same reviewed version and inputs.
function paired(findings: CapPacket["findings"], version: string, alternative: string, files: Map<string, unknown>, directory: string) {
	for (const [id, item] of Object.entries(findings)) {
		if (item.kind === "optional") continue;
		for (const choice of ["primary", "smaller"] as const) {
			const pair = choice === "primary" ? item.checks : item.smallerChecks;
			const file = choice + ".json";
			const data = files.get(resolve(realpathSync(directory), file)) as any;
			if (!pair || data?.version !== version || data.choice !== choice ||
				data[id]?.repair !== (choice === "primary" ? item.next : alternative)) return false;
			for (const part of ["original", "neighbor"] as const) {
				const ref = pair[part].result;
				if (ref?.file !== file || JSON.stringify(ref.path) !== JSON.stringify([id, part]) ||
					data[id][part + "Input"] !== pair[part].input) return false;
			}
			if (pair.challenges?.length && JSON.stringify(data[id].challenges) !== JSON.stringify(pair.challenges)) return false;
		}
	}
	return true;
}

function matchFindings(findings: CapPacket["findings"], reviewed: CapPacket["findings"]) {
	const keys = Object.keys(findings);
	const ids = Object.keys(reviewed);
	if (!ids.length || ids.length !== keys.length || !ids.every((id) => Object.hasOwn(findings, id)))
		throw new Error(`Account for exactly these findings: ${ids.join(", ")}`);
	if (ids.some((id) => findings[id]?.issue !== reviewed[id]?.issue))
		throw new Error("Use the reviewed text for the promise and each finding. The reviewed text stays local.");
	for (const item of Object.values(findings)) {
		if (!item || !kinds.includes(item.kind) || ![item.evidence, item.next].every(short) ||
			Object.keys(item).some((k) => !["kind", "issue", "evidence", "next", "checks", "smallerChecks"].includes(k)))
			throw new Error("Each finding needs a supported kind, the problem, its checked example, and a next step.");
	}
}

export function ownerRepairProof(proof: { run: number; findings: CapPacket["findings"] }, run: number, reviewed: CapPacket["findings"], directory = ".shepherd/tmp") {
	if (!proof || proof.run !== run || !proof.findings) throw new Error("Supply local repair checks for the latest failed round.");
	matchFindings(proof.findings, reviewed);
	readResults(proof.findings, directory);
	const why = repairProblem(proof.findings);
	if (why) throw new Error(why);
	return proof.findings;
}

export type CapOptions = Partial<typeof actions>;

export function capOptions(packet: CapPacket, reviewed: CapPacket["findings"], promise: string, stage: Stage, noImplement: boolean, directory = ".shepherd/tmp", wordingAt?: string, version?: string): Partial<typeof actions> {
	if (!packet?.promise || !short(packet.previous) || !packet.findings || typeof packet.findings !== "object" ||
		(packet.smallerFix !== undefined && !short(packet.smallerFix)) || Object.keys(packet).some((k) => !["promise", "previous", "findings", "smallerFix", "version"].includes(k)))
		throw new Error("Give the promise, what the last repair changed, and the evidence for each finding.");
	if (packet.promise !== promise) throw new Error("Use the reviewed text for the promise.");
	matchFindings(packet.findings, reviewed);
	const items = Object.values(packet.findings);
	if (items.some(i => i.kind === "owner" || i.kind === "private")) return { owner: actions.owner };
	if (stage === "plan" && !noImplement && items.every(i => handoffKinds.includes(i.kind)))
		return { implement: actions.implement, owner: actions.owner };
	const files = readResults(packet.findings, directory);
	const required = items.filter(i => i.kind !== "optional");
	if (version) {
		for (const [id, item] of Object.entries(packet.findings)) {
			if (item.kind === "optional") continue;
			for (const sample of [item.checks?.original, item.checks?.neighbor]) {
				const ref = sample?.result;
				if (!ref) continue;
				const path = resolve(realpathSync(directory), ref.file);
				const data = files.get(path) as any;
				if (!["primary","smaller"].includes(data?.choice) && !["primary.json","smaller.json"].includes(path.split(sep).at(-1)!)) continue;
				const part = sample === item.checks?.original ? "original" : "neighbor";
				if (data?.version !== version || data.choice !== "primary" || data[id]?.repair !== item.next ||
					data[id][part + "Input"] !== sample.input || JSON.stringify(ref.path) !== JSON.stringify([id, part]))
					throw Error("Rerun the primary probe for the current version and selected repair.");
			}
		}
	}
	if (wordingAt !== undefined) {
		const verified = items.every(item => {
			const pair = item.checks;
			const original = pair?.original?.result;
			const neighbor = pair?.neighbor?.result;
			return item.kind === "repair" && repairCase(item.issue)?.at === wordingAt &&
				original && neighbor && original.file === neighbor.file &&
				JSON.stringify(original.path) !== JSON.stringify(neighbor.path) && checked(item.issue, pair);
		});
		if (stage !== "diff" || !verified)
			throw new Error("Read the two different control results from one scratch JSON file. Both must match before reviewers can judge the wording.");
		return { recheck: actions.recheck, owner: actions.owner };
	}
	if (!required.every(i => checked(i.issue, i.checks))) return { owner: actions.owner };
	return {
		...(required.length > 0 && { review: actions.review }),
		...(packet.smallerFix && required.length && (!version || paired(packet.findings, version, packet.smallerFix, files, directory)) && required.every(i => packet.smallerFix!.trim() !== i.next.trim() && checked(i.issue, i.smallerChecks) && sameCases(i.checks!, i.smallerChecks!)) ? { narrow: actions.narrow } : {}),
		...(items.some(i => i.kind === "optional") && { followup: actions.followup }),
		owner: actions.owner,
	};
}

export const decisionKeyName = (model: string) => model.startsWith("gpt-") ? "OPENAI_API_KEY" : "TYPESAFE_API_KEY";
export const decisionKey = (model: string, keyFile?: string) => readKey(decisionKeyName(model), keyFile);

// One order's reading of a choice answer: the distribution over exactly the offered options, its unique winner, its margin.
type Reading = { probabilities: Record<string, number>; winner: string; margin: number };
export function readChoiceOrder(answer: any, offered: readonly string[]): { ok: true; reading: Reading } | { ok: false; reason: string } {
	if (!answer || typeof answer !== "object" || answer.type !== "choice") return { ok: false, reason: "missing_answer" };
	const given = answer.probabilities;
	if (!given || typeof given !== "object" || Object.keys(given).length !== offered.length || !offered.every((o) => Object.hasOwn(given, o)))
		return { ok: false, reason: "invalid_distribution" };
	const probabilities: Record<string, number> = {};
	for (const option of offered) {
		const p = given[option];
		if (typeof p !== "number" || !Number.isFinite(p) || p < 0 || p > 1) return { ok: false, reason: "invalid_distribution" };
		probabilities[option] = p;
	}
	if (Math.abs(Object.values(probabilities).reduce((sum, p) => sum + p, 0) - 1) > 0.001) return { ok: false, reason: "invalid_distribution" };
	const [first, second] = [...offered].sort((x, y) => probabilities[y] - probabilities[x]);
	if (probabilities[first] === probabilities[second]) return { ok: false, reason: "tie" };
	if (answer.choice !== first) return { ok: false, reason: "choice_mismatch" };
	return { ok: true, reading: { probabilities, winner: first, margin: probabilities[first] - probabilities[second] } };
}
// The paired reading: both option orders agree on a unique winner that clears `accept`, and each order clears `margin`.
const TOLERANCE = 1e-9;
export function readPairedChoice(forwardAnswer: unknown, reverseAnswer: unknown, offered: readonly string[], thresholds: { accept: number; margin: number }) {
	const forward = readChoiceOrder(forwardAnswer, offered);
	const reverse = readChoiceOrder(reverseAnswer, offered);
	if (!forward.ok) return { verdict: "unsure" as const, reason: `forward_${forward.reason}` };
	if (!reverse.ok) return { verdict: "unsure" as const, reason: `reverse_${reverse.reason}` };
	const scores = { forward: forward.reading, reverse: reverse.reading };
	if (forward.reading.winner !== reverse.reading.winner) return { verdict: "unsure" as const, reason: "disagreement", ...scores };
	const winner = forward.reading.winner;
	const p = Math.min(forward.reading.probabilities[winner], reverse.reading.probabilities[winner]);
	if (p < thresholds.accept - TOLERANCE) return { verdict: "unsure" as const, reason: "below_accept", p, ...scores };
	if (forward.reading.margin < thresholds.margin - TOLERANCE) return { verdict: "unsure" as const, reason: "margin_forward", p, ...scores };
	if (reverse.reading.margin < thresholds.margin - TOLERANCE) return { verdict: "unsure" as const, reason: "margin_reverse", p, ...scores };
	return { verdict: "decided" as const, choice: winner, p, ...scores };
}

type LocalState = { progress?: { repeated: number; added: number; absent: number }; stage: Stage; reviewsLeft: number; previousDecision?: string; findings: CapPacket["findings"] };
function decisionInput(local: LocalState, offered: CapOptions) {
	// Construct both provider envelopes here. Local strings, map keys and caller-supplied descriptions never enter either one.
	const items = Object.values(local.findings);
	if (local.stage !== "plan" && local.stage !== "diff" || !Number.isSafeInteger(local.reviewsLeft) || local.reviewsLeft < 1 ||
		items.some(i => !kinds.includes(i.kind) || i.kind === "private" || i.kind === "owner")) throw new Error("decision requires a local owner");
	const options = Object.fromEntries(Object.entries(actions).filter(([name]) => Object.hasOwn(offered, name))) as Partial<typeof actions>;
	if (!options.owner || Object.keys(options).length < 2) throw new Error("decision requires a local owner");
	const state = {
		stage: local.stage, reviewsLeft: local.reviewsLeft,
		...(local.progress && { progress: {
			repeated: Math.min(3, local.progress.repeated), added: Math.min(3, local.progress.added), absent: Math.min(3, local.progress.absent),
		} }),
		previousDecision: local.previousDecision && Object.hasOwn(actions, local.previousDecision) ? local.previousDecision : "none",
		findings: Object.fromEntries(kinds.map(kind => [kind, Math.min(3, items.filter(i => i.kind === kind).length)])),
		...(options.review && { originalAndNeighborPassed: items.filter(i => i.kind !== "optional").every(i => checked(i.issue, i.checks)) }),
	};
	return { state, options };
}
const INSTRUCTIONS =
	"Choose from the eligible actions using the stage, reviews left, previous choice and local check result. Counts stop at three. Absent means not raised again. A repeated decision needs a different, checked repair. Prefer a verified smaller repair. Ask the owner if these facts do not settle the choice.";
export type Thresholds = { accept: number; acceptImplement: number; margin: number };

// A decision service's pick: the same choice asked in both option orders, so the order cannot decide it.
export async function chooseAtCap(
	model: string, key: string, local: LocalState, offered: CapOptions, thresholds: Thresholds, send: (url: string, init: RequestInit) => Promise<Response> = fetch,
) {
	const { state, options } = decisionInput(local, offered);
	const names = Object.keys(options);
	const criteria = (order: string[]) => Object.fromEntries(order.map((k) => [k, options[k as keyof typeof actions] ?? null]));
	const questions: Record<string, { type: "choice"; instructions: string; criteria: Record<string, string | null> }> = {
		route_forward: { type: "choice", instructions: INSTRUCTIONS, criteria: criteria(names) },
		route_reverse: { type: "choice", instructions: INSTRUCTIONS, criteria: criteria([...names].reverse()) },
	};
	const openai = model.startsWith("gpt-");
	const body = openai ? {
		model, input: [{ role: "user", content: [{ type: "input_json", data: state }] }],
		questions: Object.entries(questions).map(([name, q]) => ({
			type: "choice", name, instructions: q.instructions, choices: Object.entries(q.criteria).map(([value, description]) => ({ value, description })),
		})),
	} : { model, state, questions };
	const reply = await send(openai ? "https://api.openai.com/v1/decisions" : "https://api.typesafe.ai/v1/systemone", {
		method: "POST", headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
		body: JSON.stringify(body), redirect: "error", signal: AbortSignal.timeout(10_000),
	});
	if (!reply.ok) throw new Error(`decision service returned HTTP ${reply.status}`);
	const data = await reply.json();
	if ((data.model ?? (openai ? model : undefined)) !== model) throw new Error("decision service returned a different model");
	const answers = openai ? Object.fromEntries(data.answers.map((a: any) => [a.name, {
		type: a.type, choice: a.choice, probabilities: Object.fromEntries((a.probabilities ?? []).map((p: any) => [p.value, p.probability])),
	}])) : data.answers;
	// Sending a plan on to implementation needs the stricter floor.
	const accept = answers.route_forward?.choice === "implement" ? thresholds.acceptImplement : thresholds.accept;
	const pick = readPairedChoice(answers.route_forward, answers.route_reverse, names, { accept, margin: thresholds.margin });
	const action = pick.verdict === "decided" ? pick.choice : "owner";
	return { action, reason: pick.verdict === "unsure" ? "the evidence was too uncertain to choose automatically" : options[action as keyof typeof actions], accept, pick, usage: data.usage };
}

// A command's pick (decision.by: {"command": [...]}): it reads {"state", "options"} as JSON on stdin and prints
// {"action", "reason"}. An action it was not offered, or any failure, goes to the owner.
export function chooseByCommand(command: string[], local: LocalState, offered: CapOptions) {
	const { state, options } = decisionInput(local, offered);
	const r = spawnSync(command[0], command.slice(1), { input: JSON.stringify({ state, options }), encoding: "utf8", timeout: 300_000 });
	if (r.status !== 0) throw new Error("decision command failed");
	const out = JSON.parse(r.stdout);
	const action = typeof out?.action === "string" && Object.hasOwn(options, out.action) ? out.action : "owner";
	const said = typeof out?.reason === "string" ? out.reason.replace(/\s+/g, " ").trim().slice(0, 400) : "";
	return { action, reason: action === out?.action && said ? said : options[action as keyof typeof actions] };
}
