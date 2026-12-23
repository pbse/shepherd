// Local counterexamples live with review receipts. Only aggregate counts go to a decider.
import { createHash } from "node:crypto";
import { clean, typed, name, valid, measure, controls, controlProblem } from "./checks.ts";
export { roles, parseData } from "./checks.ts";
import { repairCase } from "./cap-decision.ts";

type Source = { id: string; issue: string };
type Binding = { stage: string; base: string; tree: string; plan?: string; decision?: number; prior?: number };
type Sample = { input: string; expected: string; observed: string };
type Case = { sources: string[]; example: NonNullable<ReturnType<typeof repairCase>> };
export const digest = (input: unknown) => createHash("sha256").update(JSON.stringify(input)).digest("hex");
const key = /^AC[1-9]\d*@[a-z][a-z0-9-]*:(limit|identity|both)$/;
export function decisions(plan: string) {
	const rules = new Map<string, string>();
	let fence = "";
	for (const line of plan.split("\n")) {
		const mark = line.trimStart().match(/^(\x60{3,}|~{3,})(.*)$/);
		if (mark && !fence) fence = mark[1];
		else if (mark?.[1].startsWith(fence) && !mark[2].trim()) fence = "";
		if (fence || !/^Repair rule:/i.test(line.trim())) continue;
		const [, id, label] = line.trim().match(/^Repair rule: (\S+) \| (.{1,240})$/) ?? [];
		if (!key.test(id) || !label.trim() || rules.has(id)) throw Error("Use a unique Repair rule: AC1@point:limit | description");
		rules.set(id, label);
	}
	return rules;
}

export function ruleProblem(issue: string, rules: Map<string, string>, prior: Case[]) {
	const at = repairCase(issue)?.at;
	if (!at) return "Give each blocker one complete Repair case line";
	const id = typed(at);
	if (!clean(at) || (/^\[\s*AC/i.test(clean(at)) && (!id || !key.test(id)))) return "Give the full decision key and description";
	for (const [, ref] of issue.split("\n")[0].matchAll(/\[Open: ([^\]]+)\]/g)) {
		const active = prior.find(c => c.sources.includes(ref));
		if (!active || name(active.example.at) !== name(at) || measure(active.example.at) !== measure(at))
			return "Keep the decision and measurement type for " + ref;
	}
	if ((!rules.size && !prior.some(c => typed(c.example.at))) || rules.has(name(at)) || prior.some(c => name(c.example.at) === name(at)) ||
		/^(?:Measurement:\s*)?New:\s+\S|^Plan wording at .+:[1-9]\d*$/.test(at)) return;
	return "Reuse a listed decision key or prefix a different decision with New:";
}

export function collect(items: Source[]) {
	const unique = new Map<string, Case>();
	for (const item of items) {
		const example = repairCase(item.issue);
		if (!example) throw Error("Missing original case for " + item.id + ". Restore the review or request an unchanged reread.");
		const id = digest([name(example.at), measure(example.at), example.input, example.before, example.expected]);
		const entry = unique.get(id) ?? { sources: [] as string[], example };
		entry.sources.push(item.id);
		unique.set(id, entry);
	}
	return [...unique.values()];
}

export function progress(before: Source[], after: Source[]) {
	const names = (rows: Source[]) => new Set(collect(rows).map(c => name(c.example.at)));
	const previous = names(before), current = names(after);
	const repeated = [...current].filter(n => previous.has(n)).length;
	return { repeated, added: current.size - repeated, absent: previous.size - repeated };
}

export function template(binding: Binding, cases: Case[]) {
	return {
		...binding, version: digest([binding, cases]),
		checks: cases.map(({ sources, example }) => ({
			sources, at: example.at, kind: "", reference: "",
			original: { input: example.input, before: example.before, expected: example.expected, observed: "" },
			neighbor: { input: "", expected: "", observed: "" },
			challenges: controls(example.at),
		})),
	};
}
type Proof = ReturnType<typeof template>;
// The runner writes observations separately. Never use an expected value as a fallback.
export function readTrace(proof: Proof, trace: any): Proof {
	if (!proof || !trace || trace.version !== proof.version || trace.tree !== proof.tree ||
		!Array.isArray(trace.results) || !Array.isArray(proof.checks) || trace.results.length !== proof.checks.length)
		throw Error("Stale or missing results from the candidate check");
	const copy = structuredClone(proof);
	for (const [index, check] of copy.checks.entries()) {
		const row = trace.results[index];
		if (row?.at !== check.at || row?.executed !== (check.kind === "run") || !Array.isArray(row.samples) ||
			row.samples.length !== 2 + check.challenges.length) throw Error("Missing check or wrong execution type");
		for (const [i, sample] of [check.original, check.neighbor, ...check.challenges].entries()) {
			const result = row.samples[i];
			if (!valid(result?.observed) || result.input !== sample.input) throw Error("Missing observation for " + sample.input);
			sample.observed = result.observed;
		}
	}
	return copy;
}

const norm = (v: string) => v.trim().replace(/^(?:\[[a-f0-9]{8}\]\s*)+/i, "").replace(/\s+/g, " ");
export function verify(binding: Binding, cases: Case[], proof: Proof, proposal?: Record<string, Sample & { challenges?: ReturnType<typeof controls> }>) {
	const draft = template(binding, cases);
	if (!proof || proof.version !== draft.version || !Array.isArray(proof.checks) || proof.checks.length !== cases.length ||
		(["tree", "stage", "plan", "base", "decision", "prior"] as const).some(k => proof[k] !== binding[k]))
		throw Error("Stale or incomplete repair results. Run gate cases " + binding.stage + " again.");
	const outcomes = new Map<string,string>();
	for (const [i, expected] of draft.checks.entries()) {
		const check = proof.checks[i];
		const fail = (reason: string): never => { throw Error(expected.sources.join(", ") + ": " + reason); };
		if (!check || !valid(check.reference) || check.at !== expected.at || digest(check.sources) !== digest(expected.sources) ||
			check.original?.input !== expected.original.input || check.original?.expected !== expected.original.expected ||
			check.original?.before !== expected.original.before) fail("keep the reviewed case and name its check");
		const wording = binding.plan && check.at.startsWith("Plan wording at " + binding.plan + ":") &&
			/^[1-9]\d*$/.test(check.at.slice(("Plan wording at " + binding.plan + ":").length));
		if (check.kind !== "run" && !(check.kind === "inspection" && !measure(check.at) && (binding.stage === "plan" || wording)))
			fail("run the candidate check. Inspection is only for a plan or a cited wording change");
		if (!Array.isArray(check.challenges) || check.challenges.length !== expected.challenges.length) fail("check every role");
		const problem = controlProblem(check.at, check.challenges);
		if (problem) fail(problem);
		for (const sample of [check.original, check.neighbor, ...check.challenges]) {
			if (!sample || !valid(sample.input) || !valid(sample.expected) || sample.expected !== sample.observed)
				fail("expected and observed results differ or are missing");
			const id = digest([name(check.at), norm(sample.input)]);
			if (outcomes.has(id) && outcomes.get(id) !== sample.expected) fail("conflicting outcomes for one input");
			outcomes.set(id, sample.expected);
		}
		if (norm(check.neighbor.input) === norm(check.original.input)) fail("use a distinct neighbor");
		for (const id of check.sources) {
			const agreed = proposal?.[id];
			if (agreed && (agreed.input !== check.neighbor.input || agreed.expected !== check.neighbor.expected))
				fail("retain the approved neighboring check");
			if (agreed?.challenges?.some((row, n) => row.input !== check.challenges[n]?.input ||
				row.expected !== check.challenges[n]?.expected || row.role !== check.challenges[n]?.role))
				fail("retain the controls for the selected repair");
		}
	}
	return proof;
}

// Only a decision that failed again needs a fresh control. Two reviewers in one round count once.
export function freshControl(cases: Case[], previous: Proof | undefined, latest: string, proposed: Record<string, Sample>) {
	if (!previous) return;
	const groups = new Map<string, Case[]>();
	for (const c of cases) {
		const id = name(c.example.at);
		const entries = groups.get(id) ?? [];
		entries.push(c);
		groups.set(id, entries);
	}
	for (const [id, entries] of groups) {
		const sources = entries.flatMap(c => c.sources);
		const rounds = new Set(sources.map(s => s.split(" ").slice(0, 2).join(" ")));
		if (rounds.size < 2 || !rounds.has(latest)) continue;
		const controls = sources.flatMap(s => proposed[s] ? [proposed[s].input] : []);
		const used = new Set(entries.map(c => norm(c.example.input)));
		for (const c of previous.checks) if (name(c.at) === id) used.add(norm(c.neighbor.input));
		if (controls.length && !controls.some(input => valid(input) && !used.has(norm(input))))
			throw Error("Check a new neighbor for the repeated decision " + id);
	}
}

export function focus(cases: Case[], change: { plan: string; sameBase: boolean; samePromise: boolean; files: string[]; lines: number[] }) {
	const prefix = "Plan wording at " + change.plan + ":";
	const targets = cases.map(c => c.example.at.startsWith(prefix) ? c.example.at.slice(prefix.length) : "");
	return change.sameBase && change.samePromise && change.files.length === 1 && change.files[0] === change.plan &&
		targets.length > 0 && targets.every(n => /^[1-9]\d*$/.test(n)) && change.lines.length > 0 &&
		change.lines.every(line => targets.includes(String(line)));
}

export function planSize(plan: string) {
	const budgets: Record<string, number> = { small: 400, normal: 700, shared: 1000 };
	const form = plan.match(/^Plan size: (small|normal|shared|complex)$/m)?.[1] ?? "unmarked";
	const words = plan.trim().split(/\s+/).filter(Boolean).length;
	const target = budgets[form];
	return { form, words, bytes: Buffer.byteLength(plan), target, expanded: !!target && words > target };
}

// Send facts once. The full traces remain local, including each expected/observed pair.
export function reviewSummary(proof: Proof) {
	return proof.checks.map(c => ({
		sources: c.sources, at: c.at, kind: c.kind, reference: c.reference, before: c.original.before,
		results: [c.original, c.neighbor, ...c.challenges].map((sample, i) =>
			[i < 2 ? ["original", "neighbor"][i] : c.challenges[i - 2].role, sample.input, sample.observed]),
	}));
}
