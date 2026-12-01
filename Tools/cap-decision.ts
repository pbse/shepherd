// The decision after failed review rounds (SKILL.md rule 8): which actions the evidence allows, and the decider's pick
// among them. The decider is a decision service (TypeSafe or OpenAI Decisions) or a command; "owner" never reaches here.
import { spawnSync } from "node:child_process";
import { readKey } from "./config.ts";
import type { Stage } from "./roster.ts";

const actions = {
	review: "Use the specific checked repair or new evidence. Have the reviewers verify it once.",
	narrow: "Use a smaller repair or remove unneeded work, then review once. The same promised outcomes still hold.",
	followup: "Track optional work separately. Review the remaining change once, including any required repair.",
	implement: "Build the settled plan. The failing case already has a specified answer. The reviewers can check the remaining details on the actual code.",
	owner: "Ask the owner. A promised outcome must change, a product choice remains, or there is no checked way forward.",
};
const handoffKinds = ["diff-proof", "test", "fixture", "existing-query"];
const kinds = ["repair", ...handoffKinds, "optional", "owner", "private"];
const short = (s: unknown) => typeof s === "string" && !!s.trim() && s.length <= 1600;
type Example = { input: string; expected: string; observed: string };
type Checks = { reference: string; original: Example; neighbor: Example };
type Finding = { issue: string; kind: string; evidence: string; next: string; checks?: Checks; smallerChecks?: Checks };
function checked(pair?: Checks) {
	return !!pair && short(pair.reference) && [pair.original, pair.neighbor].every(c => c && short(c.input) && short(c.expected) && c.observed === c.expected)
		&& pair.original.input.trim() !== pair.neighbor.input.trim();
}
function sameCases(a: Checks, b: Checks) {
	return (["original", "neighbor"] as const).every(k => a[k].input === b[k].input && a[k].expected === b[k].expected);
}
export type CapPacket = {
	promise: string;
	previous: string;
	smallerFix?: string;
	findings: Record<string, Finding>;
};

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

export function ownerRepairProof(proof: { run: number; findings: CapPacket["findings"] }, run: number, reviewed: CapPacket["findings"]) {
	if (!proof || proof.run !== run || !proof.findings) throw new Error("Supply local repair checks for the latest failed round.");
	matchFindings(proof.findings, reviewed);
	if (Object.values(proof.findings).some(i => i.kind !== "optional" && !checked(i.checks)))
		throw new Error("Check the original and neighboring case for each remaining finding.");
	return proof.findings;
}

export type CapOptions = Partial<typeof actions>;

export function capOptions(packet: CapPacket, reviewed: CapPacket["findings"], promise: string, stage: Stage, noImplement: boolean): Partial<typeof actions> {
	if (!packet?.promise || !short(packet.previous) || !packet.findings || typeof packet.findings !== "object" ||
		(packet.smallerFix !== undefined && !short(packet.smallerFix)) || Object.keys(packet).some((k) => !["promise", "previous", "findings", "smallerFix"].includes(k)))
		throw new Error("Give the promise, what the last repair changed, and the evidence for each finding.");
	if (packet.promise !== promise) throw new Error("Use the reviewed text for the promise.");
	matchFindings(packet.findings, reviewed);
	const items = Object.values(packet.findings);
	if (items.some(i => i.kind === "owner" || i.kind === "private")) return { owner: actions.owner };
	if (stage === "plan" && !noImplement && items.every(i => handoffKinds.includes(i.kind)))
		return { implement: actions.implement, owner: actions.owner };
	const required = items.filter(i => i.kind !== "optional");
	if (!required.every(i => checked(i.checks))) return { owner: actions.owner };
	return {
		...(required.length > 0 && { review: actions.review }),
		...(packet.smallerFix && required.length && required.every(i => packet.smallerFix!.trim() !== i.next.trim() && checked(i.smallerChecks) && sameCases(i.checks!, i.smallerChecks!)) ? { narrow: actions.narrow } : {}),
		...(items.some(i => i.kind === "optional") && { followup: actions.followup }),
		owner: actions.owner,
	};
}

// The service's key: from the environment, else from an env-format file (the main checkout's .env unless decision.keyFile names one).
export const decisionKey = (model: string, envFile: string) => readKey(model.startsWith("gpt-") ? "OPENAI_API_KEY" : "TYPESAFE_API_KEY", envFile);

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

type LocalState = { stage: Stage; reviewsLeft: number; previousDecision?: string; findings: CapPacket["findings"] };
function decisionInput(local: LocalState, offered: CapOptions) {
	// Construct both provider envelopes here. Local strings, map keys and caller-supplied descriptions never enter either one.
	const items = Object.values(local.findings);
	if (local.stage !== "plan" && local.stage !== "diff" || !Number.isSafeInteger(local.reviewsLeft) || local.reviewsLeft < 1 ||
		items.some(i => !kinds.includes(i.kind) || i.kind === "private" || i.kind === "owner")) throw new Error("decision requires a local owner");
	const options = Object.fromEntries(Object.entries(actions).filter(([name]) => Object.hasOwn(offered, name))) as Partial<typeof actions>;
	if (!options.owner || Object.keys(options).length < 2) throw new Error("decision requires a local owner");
	const state = {
		stage: local.stage, reviewsLeft: local.reviewsLeft,
		previousDecision: local.previousDecision && Object.hasOwn(actions, local.previousDecision) ? local.previousDecision : "none",
		findings: Object.fromEntries(kinds.map(kind => [kind, Math.min(3, items.filter(i => i.kind === kind).length)])),
		...(options.review && { originalAndNeighborPassed: items.filter(i => i.kind !== "optional").every(i => checked(i.checks)) }),
	};
	return { state, options };
}
const INSTRUCTIONS =
	"Choose from the eligible actions using the stage, reviews left, previous choice and local check result. Finding counts stop at three. Prefer a verified smaller repair. Ask the owner if these facts do not settle the choice.";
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
