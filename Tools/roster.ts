// Shepherd's settings and reviewer roster (SKILL.md, Reviewer roster): the settings check, who reviews, the newest listed
// version of each model, the model check, attempt outcomes and the Seats record line. Pure, so gate.ts, precheck.ts,
// metrics.ts and roster.test.ts share it.

import { parseData } from "./checks.ts";
import { repoName } from "./github.ts";

export type Stage = "plan" | "diff";
export const hookStages = ["pickup", "plan", "implement", "diff", "ci", "merge"] as const;
export type HookStage = (typeof hookStages)[number];
export type Runner = "codex" | "claude" | "agy" | "command";
export type Seat = {
	family: string;
	runner: Runner;
	model: string;
	effort: string;
	minutes: number;
	command?: string[];
	fallback?: { model: string; effort?: string; minutes?: number } | null;
	// Variables added to this seat's process, for a CLI that chooses its credentials or endpoint from the environment.
	env?: Record<string, string>;
	// A command seat's own way to list the models its program can run, one ID per line, so a `*` resolves and an
	// unlisted model is refused before a round, as for the built-in runners.
	models?: string[];
};
type StageSeats = { count: number; order?: string[]; seats: Record<string, Seat> };
// Who decides after failed rounds: "owner", a TypeSafe model (jev-...), an OpenAI Decisions model (gpt-...), or a command.
export type Decider = string | { command: string[] };
export type Settings = {
	github?: { repository?: string; issueRepository?: string; pushRemote?: string };
	// The Shepherd revision a run must be (a tag or commit of Shepherd's own repository); unset, its upstream's default branch.
	skill?: { ref: string };
	base: string;
	remote: string;
	plansDir: string;
	tmpDir: string;
	rules: string[];
	hooks: Partial<Record<HookStage, string[]>>;
	authors: Record<string, string>;
	plan: StageSeats & { bar: number };
	diff: StageSeats;
	decision: {
		by: Decider;
		after: number | Record<Stage, number>;
		ceiling: number | Record<Stage, number>;
		stages: Stage[];
		accept: number;
		acceptImplement: number;
		margin: number;
		keyFile?: string;
	};
	simplify: { line: string; skill?: string } | null;
	tracker: { kind: "linear" | "github"; states: { started: string; review: string; done: string } };
	workspace: { create: string; remove: string };
	precheck: {
		ciOnly?: boolean;
		budgetMinutes: number;
		env: Record<string, string>;
		steps: { name: string; run: string }[];
		tests: null | { run: string; select?: string; report: "vitest" | "none"; msPerFile: number; first: string[]; history?: { workflow: string; job: string } | null };
	};
	testFiles: string[];
	generated: { paths: string[]; step: string }[];
	merge: { command: string; maxBehind: number | null };
};
export type Listing = { id: string; efforts?: string[] }[];
export type Outcome = "PASS" | "FAIL" | "timeout" | "capacity" | "error" | "cancelled";
export type SeatEntry = { model: string; effort: string; outcome: Outcome; seconds?: number };

// A built-in runner's model family; a command seat names its own. No seat reviews work its own family wrote (rule 1).
const RUNNER_FAMILY: Record<string, string> = { codex: "openai", claude: "anthropic", agy: "google" };
// agy serves models of more than one family, so an agy seat's family follows a model name that says whose it is.
const MODEL_FAMILY: [RegExp, string][] = [[/^claude-/, "anthropic"], [/^gpt-/, "openai"], [/^gemini-/, "google"]];
export const modelFamily = (model: unknown): string | undefined => (typeof model === "string" ? MODEL_FAMILY.find(([re]) => re.test(model))?.[1] : undefined);
// `claude --help`: --effort low, medium, high, xhigh, max. Nothing lists which Claude model serves which effort.
const CLAUDE_EFFORTS = ["low", "medium", "high", "xhigh", "max"];
const isObject = (v: unknown): v is Record<string, any> => typeof v === "object" && v !== null && !Array.isArray(v);
const named = (v: unknown): v is string => typeof v === "string" && v !== "";
const whole = (v: unknown) => Number.isInteger(v) && (v as number) > 0;
const unit = (v: unknown) => typeof v === "number" && v > 0 && v <= 1;
const list = (v: unknown) => Array.isArray(v) && v.every(named);
export const perStage = (v: number | Record<Stage, number>, stage: Stage) => (typeof v === "number" ? v : v[stage]);
export const deciderName = (by: Decider) => (typeof by === "string" ? by : `command:${by.command[0]}`);

// The settings files merged in order, field by field: an object merges, anything else replaces, and null removes a
// seat, a fallback or an optional section. A key nobody reads is refused, so a typo cannot fall back to a default
// unnoticed, and every field present must be valid. Refuses with the setting's path.
export function loadSettings(...layers: unknown[]): Settings {
	const merge = (a: unknown, b: unknown): unknown =>
		isObject(a) && isObject(b)
			? Object.fromEntries([...new Set([...Object.keys(a), ...Object.keys(b)])].map((k) => [k, k in b ? merge(a[k], b[k]) : a[k]]))
			: b === undefined
				? a
				: b;
	const s = structuredClone(layers.reduce(merge)) as any;
	const fail = (path: string, why: string): never => {
		throw new Error(`setting ${path}: ${why}`);
	};
	// Each field of an object: [check, what it must be]; a trailing "?" on the name makes it optional.
	type Field = [(v: any) => boolean, string];
	const check = (obj: unknown, path: string, fields: Record<string, Field>) => {
		if (!isObject(obj)) return fail(path, "missing or not an object");
		const names = Object.keys(fields).map((k) => k.replace(/\?$/, ""));
		for (const key of Object.keys(obj)) if (!names.includes(key)) fail(`${path}.${key}`, "unknown key");
		for (const [raw, [ok, what]] of Object.entries(fields)) {
			const key = raw.replace(/\?$/, "");
			if (!(key in obj) || obj[key] === undefined) raw.endsWith("?") || fail(`${path}.${key}`, "missing");
			else if (!ok(obj[key])) fail(`${path}.${key}`, `must be ${what}`);
		}
		return obj;
	};
	const any: Field = [() => true, ""];
	const text: Field = [named, "a non-empty string"];
	const texts: Field = [list, "a list of strings"];
	const count: Field = [whole, "a positive whole number"];
	const stages = (v: any) => whole(v) || (isObject(v) && whole(v.plan) && whole(v.diff) && Object.keys(v).length === 2);
	check(s, "(top)", {
		base: text, remote: [(v) => typeof v === "string", 'a remote name, or "" for a local base branch'], plansDir: text, tmpDir: text, rules: texts,
		"github?": any, "skill?": any, hooks: any, authors: any, plan: any, diff: any, decision: any, simplify: any, tracker: any, workspace: any, precheck: any, testFiles: texts, generated: any, merge: any,
	});
	// A later file's `"skill": null` removes an earlier file's pin.
	if (s.skill == null) delete s.skill;
	else check(s.skill, "skill", { ref: [(v) => named(v) && /^[A-Za-z0-9][\w./-]*$/.test(v) && !v.includes(".."), "a tag or a commit of Shepherd's repository"] });
	if (s.github !== undefined) {
		const repo: Field = [repoName, "owner/repo or host/owner/repo"];
		check(s.github, "github", { "repository?": repo, "issueRepository?": repo, "pushRemote?": text });
	}
	const skillPath = (p: string) => {
		const path = p.replace(/^~\/\.(?:agents|claude|codex)\/skills\//, "");
		return path.endsWith("/SKILL.md") && path.split("/").every(part =>
			/^[.\w-][.\w -]*$/.test(part) && part !== "." && part !== "..");
	};
	check(s.hooks, "hooks", Object.fromEntries(hookStages.map(stage => [stage + "?", [
		(v: unknown) => Array.isArray(v) && v.every(p => typeof p === "string" && skillPath(p)) && new Set(v).size === v.length,
		"an ordered list of distinct SKILL.md paths",
	]])));
	if (!isObject(s.authors) || !Object.keys(s.authors).length || !Object.values(s.authors).every(named)) fail("authors", "must map each author name to its model family");
	// Families compare exactly, so one written two ways ("Anthropic", "anthropic") would let a family review its own work.
	const families = [...Object.values<string>(s.authors), ...(["plan", "diff"] as const).flatMap((stage) => Object.values<any>(s[stage]?.seats ?? {}).map((seat) => seat?.family).filter(named))];
	for (const family of families) if (family !== family.toLowerCase().trim()) fail("family", `"${family}" must be lower case with no spaces around it`);
	for (const stage of ["plan", "diff"] as const) {
		const bar: Record<string, Field> = stage === "plan" ? { bar: [(v) => Number.isInteger(v) && v >= 0 && v <= 40, "a whole number from 0 to 40"] } : {};
		check(s[stage], stage, { count, "order?": texts, seats: [isObject, "an object of seats"], ...bar });
		for (const name of Object.keys(s[stage].seats)) if (s[stage].seats[name] === null) delete s[stage].seats[name];
		for (const [name, seat] of Object.entries<any>(s[stage].seats)) {
			const path = `${stage}.seats.${name}`;
			if (isObject(seat) && !("family" in seat) && RUNNER_FAMILY[seat.runner]) seat.family = (seat.runner === "agy" && modelFamily(seat.model)) || RUNNER_FAMILY[seat.runner];
			// A later file's null removes what an earlier file gave the seat for another program.
			if (isObject(seat)) for (const key of ["command", "models", "env"]) if (seat[key] === null) delete seat[key];
			// Rule 1 compares families, so an agy seat cannot serve one family's model under another family's name.
			const sameFamily = (model: unknown, where: string) => {
				const family = isObject(seat) && seat.runner === "agy" ? modelFamily(model) : undefined;
				if (family && family !== seat.family) fail(where, `${model} is a model of the ${family} family, so this seat's family must be ${family}`);
			};
			check(seat, path, {
				family: text, runner: [(v) => ["codex", "claude", "agy", "command"].includes(v), "codex, claude, agy or command"],
				model: [named, "a model name or pattern"], effort: [named, "an effort"], minutes: count,
				"command?": [(v) => list(v) && v.length > 0, "a command as a list of strings"], "fallback?": any,
				"models?": [(v) => list(v) && v.length > 0, "a command as a list of strings"],
				"env?": [(v) => isObject(v) && Object.entries(v).every(([k, x]) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(k) && typeof x === "string"), "an object of environment variable names and string values"],
			});
			sameFamily(seat.model, `${path}.family`);
			if ((seat.runner === "command") !== !!seat.command) fail(`${path}.command`, "is for the command runner, which needs it");
			if (seat.models && seat.runner !== "command") fail(`${path}.models`, `is for the command runner; the ${seat.runner} runner lists its own models`);
			if (seat.fallback == null) {
				delete seat.fallback;
				continue;
			}
			if (!["claude", "agy", "command"].includes(seat.runner)) fail(`${path}.fallback`, `the ${seat.runner} runner has no fallback`);
			check(seat.fallback, `${path}.fallback`, { model: [named, "a model name or pattern"], "effort?": [named, "an effort"], "minutes?": count });
			sameFamily(seat.fallback.model, `${path}.fallback.model`);
		}
		const names = Object.keys(s[stage].seats);
		if (s[stage].order && (s[stage].order.length !== names.length || !names.every((n) => s[stage].order.includes(n)))) fail(`${stage}.order`, `must name each seat once: ${names.join(", ")}`);
	}
	const d = check(s.decision, "decision", {
		by: [(v) => (named(v) && /^(owner$|jev-|gpt-)/.test(v)) || (isObject(v) && list(v.command) && v.command.length > 0 && Object.keys(v).length === 1), 'owner, a jev-... or gpt-... model, or {"command": [...]}'],
		after: [stages, "a positive whole number, or one each for plan and diff"], ceiling: [stages, "a positive whole number, or one each for plan and diff"],
		stages: [(v) => Array.isArray(v) && v.every((x) => x === "plan" || x === "diff"), "a list of plan and diff"],
		accept: [unit, "a number above 0, up to 1"], acceptImplement: [unit, "a number above 0, up to 1"], margin: [unit, "a number above 0, up to 1"], "keyFile?": text,
	});
	for (const stage of ["plan", "diff"] as const) if (perStage(d.ceiling, stage) < perStage(d.after, stage)) fail("decision.ceiling", "must not be under decision.after");
	if (s.simplify !== null) check(s.simplify, "simplify", { line: [(v) => named(v) && /^[A-Za-z][\w -]*$/.test(v), "a plain label"], "skill?": text });
	check(s.tracker, "tracker", { kind: [(v) => v === "linear" || v === "github", "linear or github"], states: [isObject, "an object"] });
	check(s.tracker.states, "tracker.states", { started: text, review: text, done: text });
	check(s.workspace, "workspace", { create: text, remove: text });
	check(s.precheck, "precheck", { "ciOnly?": [(v) => typeof v === "boolean", "true or false"], budgetMinutes: count, env: [(v) => isObject(v) && Object.values(v).every((x) => typeof x === "string"), "an object of strings"], steps: [Array.isArray, "a list"], tests: any });
	if (s.precheck.ciOnly && (s.precheck.steps.length || s.precheck.tests)) fail("precheck.ciOnly", "choose local checks or CI only");
	s.precheck.steps.forEach((step: unknown, i: number) => check(step, `precheck.steps[${i}]`, { name: [(v) => named(v) && !v.startsWith("unit tests"), 'a name that does not start with "unit tests"'], run: text }));
	if (new Set(s.precheck.steps.map((x: any) => x.name)).size !== s.precheck.steps.length) fail("precheck.steps", "step names must differ");
	if (s.precheck.tests !== null) {
		check(s.precheck.tests, "precheck.tests", { run: text, "select?": text, report: [(v) => v === "vitest" || v === "none", "vitest or none"], msPerFile: count, first: texts, "history?": any });
		if (s.precheck.tests.history != null) check(s.precheck.tests.history, "precheck.tests.history", { workflow: text, job: text });
	}
	if (!Array.isArray(s.generated)) fail("generated", "must be a list");
	s.generated.forEach((g: any, i: number) => {
		check(g, `generated[${i}]`, { paths: texts, step: text });
		if (!s.precheck.steps.some((x: any) => x.name === g.step)) fail(`generated[${i}].step`, "must name a precheck step, whose command proves the generated files");
	});
	check(s.merge, "merge", { command: text, maxBehind: [(v) => v === null || (Number.isInteger(v) && v >= 0), "a whole number of commits, or null for no limit"] });
	return s as Settings;
}

// A line split into words the way a shell would: spaces separate, quotes group, and a backslash keeps the next
// character (inside double quotes only before " \ $ and `, as in sh).
export function splitWords(text: string): string[] {
	const words: string[] = [];
	let word: string | undefined;
	let quote = "";
	for (let i = 0; i < text.length; i++) {
		const c = text[i];
		if (quote) {
			if (c === quote) quote = "";
			else if (c === "\\" && quote === '"' && '"\\$`'.includes(text[i + 1] ?? " ")) word = (word ?? "") + text[++i];
			else word = (word ?? "") + c;
		} else if (c === '"' || c === "'") {
			quote = c;
			word ??= "";
		} else if (c === "\\" && i + 1 < text.length) word = (word ?? "") + text[++i];
		else if (/\s/.test(c)) {
			if (word !== undefined) words.push(word);
			word = undefined;
		} else word = (word ?? "") + c;
	}
	if (quote) throw new Error(`unclosed ${quote} in: ${text}`);
	if (word !== undefined) words.push(word);
	return words;
}
// One reviewer seat as `shepherd init --seat` takes it: its name, the stages it sits at, whether it goes first, and its
// settings. Written as words (name=gemini family=google model=gem-3-pro command="my-cli {model} {promptFile}"), or as
// the same object in JSON, where every field a seat can have is allowed.
export type SeatSpec = { name: string; stages: Stage[]; first: boolean; seat: Record<string, unknown> };
const SPEC_WORDS = "name, family, runner, model, effort, minutes, command, models, fallback, fallback.effort, fallback.minutes, env.NAME, stage, first";
export function seatSpec(spec: string | Record<string, unknown>): SeatSpec {
	const fail = (why: string): never => {
		throw new Error(`--seat: ${why}`);
	};
	let fields: Record<string, any> = {};
	if (typeof spec !== "string") fields = { ...spec };
	else
		for (const word of splitWords(spec)) {
			const at = word.indexOf("=");
			const [key, value] = at < 0 ? [word, ""] : [word.slice(0, at), word.slice(at + 1)];
			const fallback = () => (isObject(fields.fallback) ? fields.fallback : {});
			if (key === "first" && (at < 0 || value === "true")) fields.first = true;
			else if (!value) fail(`${key} needs a value, as ${key}=...`);
			else if (["name", "family", "runner", "model", "effort"].includes(key)) fields[key] = value;
			else if (key === "minutes") fields.minutes = Number(value);
			else if (key === "command" || key === "models") fields[key] = splitWords(value);
			else if (key === "stage") fields.stages = value === "both" ? ["plan", "diff"] : [value];
			else if (key === "fallback") fields.fallback = value === "none" ? null : { ...fallback(), model: value };
			else if (key === "fallback.effort") fields.fallback = { ...fallback(), effort: value };
			else if (key === "fallback.minutes") fields.fallback = { ...fallback(), minutes: Number(value) };
			else if (/^env\.[A-Za-z_][A-Za-z0-9_]*$/.test(key)) fields.env = { ...fields.env, [key.slice(4)]: value };
			else fail(`unknown field ${key}; the fields are ${SPEC_WORDS}`);
		}
	const { name, stages = fields.stage === undefined ? ["plan", "diff"] : [fields.stage].flat(), stage: _, first = false, ...seat } = fields;
	if (!named(name) || !/^[A-Za-z][\w-]*$/.test(name)) fail("a seat needs name=<letters, digits, dashes>");
	if (!Array.isArray(stages) || !stages.length || !stages.every((s) => s === "plan" || s === "diff")) fail(`${name}: stage is plan, diff or both`);
	if (!Object.keys(seat).length) fail(`${name} needs at least one setting; the fields are ${SPEC_WORDS}`);
	if (seat.command && !seat.runner) seat.runner = "command";
	return { name, stages: [...new Set(stages as Stage[])], first: first === true, seat };
}

// Rule 1: who reviews. A stage's seats in order, without the family that wrote the work, the first `count` of them.
export function expectedSeats(s: Settings, stage: Stage, author: string): string[] | { error: string } {
	const family = s.authors[author];
	if (!family) return { error: `--author must be one of ${Object.keys(s.authors).join(", ")} (settings: authors)` };
	const names = (s[stage].order ?? Object.keys(s[stage].seats)).filter((n) => s[stage].seats[n].family !== family);
	if (names.length < s[stage].count) return { error: `${stage} needs ${s[stage].count} reviewers outside the ${family} family and has ${names.length} (${names.join(", ") || "none"})` };
	return names.slice(0, s[stage].count);
}
// A path matcher over glob patterns (testFiles, generated paths, precheck.tests.first): `**` crosses folders, `*` and `?`
// stay inside one name. Written out, so the tools need no runtime's own glob.
const globRe = (glob: string) =>
	new RegExp(
		`^${glob
			.split(/(\*\*\/|\*\*|\*|\?)/)
			.map((part) => (part === "**/" ? "(?:.*/)?" : part === "**" ? ".*" : part === "*" ? "[^/]*" : part === "?" ? "[^/]" : part.replace(/[.+^$${}()|[\]\\]/g, "\\$&")))
			.join("")}$`,
	);
export const matcher = (globs: string[]) => {
	const compiled = globs.map(globRe);
	return (p: string) => compiled.some((re) => re.test(p));
};

// A pattern's one `*` is a dotted version, and the highest wins in numeric order: gpt-6.2-sol > gpt-6.1-sol > gpt-6-sol >
// gpt-5.6-sol, and 6.10 > 6.9. A pattern with no `*` matches only itself.
export function newest(pattern: string, ids: string[]): string | undefined {
	const re = new RegExp(`^${pattern.split("*").map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join("(\\d+(?:\\.\\d+)*)")}$`);
	let best: { id: string; version: string } | undefined;
	for (const id of ids) {
		const m = id.match(re);
		if (m && (!best || (m[1] ?? "").localeCompare(best.version, "en", { numeric: true }) > 0)) best = { id, version: m[1] ?? "" };
	}
	return best?.id;
}

// ~/.codex/models_cache.json: the models this account may pick, with their efforts; hidden ones are not offered.
export const codexListing = (json: string): Listing =>
	(JSON.parse(json).models ?? [])
		.filter((m: any) => m.visibility === "list")
		.map((m: any) => ({ id: m.slug, efforts: (m.supported_reasoning_levels ?? []).map((level: any) => level.effort) }));
// `agy-review --models` (agy's model list): "<id>\t<name>" per line after a progress line; the effort is the ID's suffix.
// A command seat's `models` output: one model per line, its ID the first word. IDs keep whatever shape the program
// uses (qwen2.5-coder:32b, google/gemini-pro); a line that does not start with one is skipped.
export const lineListing = (stdout: string): Listing =>
	stdout
		.split("\n")
		.map((line) => line.trim().split(/\s+/)[0])
		.filter((id) => /^[A-Za-z0-9][\w.:/@-]*$/.test(id))
		.map((id) => ({ id }));
export const agyListing = (stdout: string): Listing =>
	stdout
		.split("\n")
		.map((line) => line.split("\t")[0].trim())
		.filter((id) => /^[a-z0-9][a-z0-9.-]*$/.test(id))
		.map((id) => ({ id }));

// The ID a runner will be asked for, or why not, from what that runner itself can show (AC4).
export function resolve(runner: Runner, model: string, effort: string, listing?: Listing): { id: string } | { error: string } {
	if (runner === "command") {
		// With the seat's own list (settings: models), a command seat is checked like any other. Without one, the model is
		// passed as written, so a pattern has nothing to resolve against.
		if (listing) {
			const id = newest(model, listing.map((m) => m.id));
			return id ? { id } : { error: `the seat's models command lists no ${model}` };
		}
		return model.includes("*") ? { error: `${model} is a pattern, and this seat has no "models" command to resolve it against; name the model, or add one` } : { id: model };
	}
	listing ??= [];
	if (runner === "claude") {
		if (!/^[a-z]+$/.test(model) && !/^claude-[a-z0-9.-]+$/.test(model)) return { error: `${model} is neither a Claude alias nor a full model ID` };
		return CLAUDE_EFFORTS.includes(effort) ? { id: model } : { error: `claude has no effort ${effort} (${CLAUDE_EFFORTS.join(", ")})` };
	}
	const ids = listing.map((m) => m.id);
	// agy names most models with their effort (gemini-4-neon-high) and some without (gemini-pro-orchestrator): the
	// name with the effort is tried first, then the name as written.
	const id = runner === "agy" ? (newest(`${model}-${effort}`, ids) ?? newest(model, ids)) : newest(model, ids);
	if (!id) return { error: runner === "agy" ? `agy lists neither ${model}-${effort} nor ${model}` : `${runner} lists no ${model}` };
	const efforts = listing.find((m) => m.id === id)?.efforts ?? [];
	if (runner === "codex" && !efforts.includes(effort)) return { error: `${id} has no effort ${effort} (it lists ${efforts.join(", ") || "none"})` };
	return { id };
}

// Provider overload only; a 429 is often a usage limit, and "529" elsewhere (a path) is not capacity (rule 3).
export const CAPACITY = /API Error: 529\b(?:[^\n]*"type":\s*"overloaded_error"| [Oo]verloaded\b)/;
// What a CLI's own output says: the review text, the diagnostic (a Claude is_error result joins it), and the model and
// effort it ran: Claude's modelUsage keys, Codex's banner lines. agy and a command seat report neither.
export function readOutput(runner: Runner, stdout: string, stderr: string) {
	let text = stdout;
	let diagnostic = stderr;
	let served: string[] | null = null;
	let servedEffort: string | undefined;
	if (runner === "claude") {
		try {
			const j = JSON.parse(stdout);
			text = j.is_error ? "" : String(j.result ?? "");
			if (j.is_error) diagnostic += String(j.result ?? "");
			if (j.modelUsage) served = Object.keys(j.modelUsage);
		} catch {
			text = "";
		}
	}
	if (runner === "codex") {
		served = stderr.match(/^model: (\S+)$/m)?.slice(1) ?? null;
		servedEffort = stderr.match(/^reasoning effort: (\S+)$/m)?.[1];
	}
	return { text, diagnostic, served, servedEffort };
}
// A review's verdict: exactly one VERDICT line, reading PASS or FAIL.
export function verdictOf(text: string): { verdict?: "PASS" | "FAIL"; lines: number } {
	const lines = text.split("\n").filter((line) => /^[*`\s]*VERDICT:/.test(line));
	const verdict = lines.length === 1 ? lines[0].match(/^[*`\s]*VERDICT:\s*(PASS|FAIL)[*`\s]*$/)?.[1] : undefined;
	return { verdict: verdict as "PASS" | "FAIL" | undefined, lines: lines.length };
}

// The plan scorecard gate.ts puts in every plan prompt (SKILL.md rule 4a): four axes, 0-10 each; the bar per seat is the plan.bar setting.
export const AXES = ["Correctness", "Blast radius", "Delivery effort and reuse", "Proof of outcome"];
const SCORES = new RegExp(`^[*\`\\s]*SCORES:[*\`\\s]*${AXES.map((a) => `${a} (\\d+)(?:\\s*/\\s*10)?`).join(",\\s*")}[*\`\\s.]*$`, "i");
export const COUNT = /^[*`\s]*BLOCKING:[*`\s]*(\d+)[*`\s]*$/;
// An answer's BLOCKING finding lines: each line that opens with BLOCKING, apart from the count line.
export const blockingLines = (text: string) => text.split("\n").filter((l) => /^[*`\s-]*BLOCKING\b/.test(l) && !COUNT.test(l));
// Each BLOCKING finding whole: its line and every line beneath it, up to the next finding, footer line, heading or rule.
export function blockingFindings(text: string): string[] {
	const found: string[][] = [];
	let open = false;
	for (const l of text.split("\n")) {
		if (blockingLines(l).length) open = found.push([l]) > 0;
		else if (/^[*`\s-]*(BLOCKING|NOTE|VERDICT|SCORES|Could not verify)\b|^\s*(#|(---|\*\*\*)\s*$)/.test(l)) open = false;
		else if (open) found.at(-1)?.push(l);
	}
	return found.map((f) => f.join("\n").trimEnd());
}
// A plan answer's scores and BLOCKING count, checked against its finding lines and its verdict; never inferred.
export function planCard(text: string, verdict: string, bar: number): { scores: number[]; total: number; blocking: number } | { error: string } {
	const lines = text.split("\n");
	const scored = lines.filter((l) => /^[*`\s]*SCORES:/i.test(l));
	const counts = lines.flatMap((l) => l.match(COUNT)?.[1] ?? []);
	const findings = blockingLines(text).length;
	if (scored.length !== 1) return { error: `${scored.length} SCORES lines, need one` };
	const scores = scored[0].match(SCORES)?.slice(1).map(Number);
	if (!scores || scores.some((s) => s > 10)) return { error: `SCORES must read ${AXES.map((a) => `${a} <0-10>`).join(", ")}` };
	if (counts.length !== 1) return { error: `${counts.length} BLOCKING count lines, need one` };
	const blocking = Number(counts[0]);
	const total = scores.reduce((a, b) => a + b, 0);
	if (blocking !== findings) return { error: `BLOCKING: ${blocking} with ${findings} BLOCKING findings` };
	if ((verdict === "FAIL") !== blocking > 0) return { error: `VERDICT: ${verdict} with BLOCKING: ${blocking}` };
	if (verdict === "PASS" && total < bar) return { error: `VERDICT: PASS at ${total}/40, under ${bar}` };
	return { scores, total, blocking };
}
// A diff answer's BLOCKING count, checked against its finding lines and its verdict, as planCard checks a plan answer's.
export function countCheck(text: string, verdict: string): string | undefined {
	const counts = text.split("\n").flatMap((l) => l.match(COUNT)?.[1] ?? []);
	if (counts.length !== 1) return `${counts.length} BLOCKING count lines, need one`;
	const [blocking, findings] = [Number(counts[0]), blockingLines(text).length];
	if (blocking !== findings) return `BLOCKING: ${blocking} with ${findings} BLOCKING findings`;
	if ((verdict === "FAIL") !== blocking > 0) return `VERDICT: ${verdict} with BLOCKING: ${blocking}`;
	return undefined;
}
// A pull request's checks as `gh pr checks --json name,bucket` lists them: why its head is not ready to merge, if it is not.
export function checksVerdict(checks: { name: string; bucket: string }[]): string | undefined {
	const named = (...buckets: string[]) => [...new Set(checks.filter((c) => buckets.includes(c.bucket)).map((c) => c.name))];
	const [failed, pending] = [named("fail", "cancel"), named("pending")];
	if (failed.length) return `failed: ${failed.join(", ")}`;
	return pending.length ? `still running: ${pending.join(", ")}` : undefined;
}
// A missing required input is an incomplete review for either verdict.
export function reviewAccess(text: string, stage: string, verdict = "PASS"): string | undefined {
	const entries = text.split("\n").filter(line => /^Reviewed input:/i.test(line.trim()));
	if (entries.length !== 1 || entries[0].trim().toLowerCase() !== "reviewed input: " + stage)
		return `Read the required ${stage} and write "Reviewed input: ${stage}". If you cannot read it, report "Reviewed input: unavailable".`;
	const limit = unverifiedOf(text);
	if (verdict === "PASS" && limit && !/^optional:\s+\S/i.test(limit))
		return "The reviewer reported an unverified input. Inspect the required material; label only a genuinely optional limitation as optional.";
}

const limitationField = /^[#>*_`\s-]*(?:\d+[.)]\s*)?could not verify\b[^:]*:/i;

// A cap can hand off only what the reviewer declared in one field of its saved answer.
export function planLimitAllowsHandoff(answer: string, recorded: string | undefined, plan: string, readable: (ref: string) => boolean) {
	return planEvidence(answer, recorded, plan, readable).kind === "settled";
}

export function planEvidence(answer: string, recorded: string | undefined, plan: string, readable: (ref: string) => boolean, path?: string) {
	const unknown = { kind: "unknown" } as const;
	const settled = { kind: "settled" } as const;
	const fields = answer.split("\n").filter(line => limitationField.test(line));
	if (fields.length !== 1 || unverifiedOf(answer) !== recorded) return unknown;
	const value = fields[0].slice(fields[0].indexOf(":") + 1).trim();
	if (!recorded) return /^[-*\s]*none\.?$/i.test(value) ? settled : unknown;
	if (value !== recorded) return unknown;
	const target = value.match(/^Retrieve: ([^/:\s][^:\r\n]*:[1-9]\d*)$/)?.[1];
	if (target && !target.split("/").includes("..") && readable(target)) return { kind: "recover", targets: [target] } as const;
	if (futureEvidenceOnly(value, plan, readable, path)) return settled;
	if (!path) return unknown;
	let entries;
	try { entries = parseData(value); } catch { return unknown; }
	if (!Array.isArray(entries) || !entries.length) return unknown;
	const targets = new Set<string>();
	for (const entry of entries) {
		if (futureEvidenceOnly(JSON.stringify([entry]), plan, readable, path)) continue;
		if (typeof entry?.source !== "string" || !entry.source.startsWith(path + ":") ||
			!/^[1-9]\d*$/.test(entry.source.slice(path.length + 1))) return unknown;
		const possible = plan.split("\n").flatMap((line, i) => {
			if (typeof entry.due !== "string" || !line.includes(entry.due)) return [];
			const source = path + ":" + (i + 1);
			return futureEvidenceOnly(JSON.stringify([{ ...entry, source }]), plan, () => true, path) ? [source] : [];
		});
		if (possible.length !== 1 || !readable(possible[0])) return unknown;
		targets.add(possible[0]);
	}
	return targets.size ? { kind: "recover", targets: [...targets] } as const : unknown;
}

// Only reviewers supply this declaration. Preserve their original limitation in the receipt.
function futureEvidenceOnly(
	raw: string,
	plan: string,
	readable: (reference: string) => boolean,
	path?: string,
): boolean {
	let limits: unknown;
	try {
		limits = parseData(raw);
	} catch {
		return false;
	}
	if (!Array.isArray(limits) || !limits.length) return false;
	return limits.every((item) => {
		if (!item || typeof item.detail !== "string" || !item.detail.trim()) return false;
		if (item.stage === "implementation") return Object.keys(item).length === 2;
		if (item.stage !== "post-release" || Object.keys(item).length !== 5) return false;
		const { source, owner, due } = item;
		if (
			typeof source !== "string" ||
			(!/^[^/\s:][^:\r\n]*:[1-9]\d*$/.test(source) || source.split("/").includes("..")) ||
			typeof owner !== "string" ||
			!owner.trim() ||
			typeof due !== "string" ||
			!/^\d{4}-\d\d-\d\d$/.test(due)
		)
			return false;
		const date = new Date(due);
		return (
			!Number.isNaN(date.getTime()) &&
			date.toISOString().slice(0, 10) === due &&
			plan.split("\n").some((entry, i) => entry.split(";").some(line => {
				if (line.match(/\b\d{4}-\d\d-\d\d\b/g)?.length !== 1) return false;
				if ([source, owner, due].every((field) => new RegExp(`(?<![\\w./-])${field.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w./-])`, "u").test(line))) return true;
				if (!path || source !== path + ":" + (i + 1)) return false;
				const fields = line.split(/[|,]/).map(f => f.trim().replace(/^(owner|due):?\s+/i, ""));
				return fields.some((f, n) => f === owner && fields[n + 1] === due);
			})) &&
			readable(source)
		);
	});
}

export function rebaseImpact(
	upstream: string[],
	candidate: string[],
	inert: () => boolean,
	cosmetic: (file: string) => boolean,
	planDoc: (file: string) => boolean,
) {
	if (upstream.length > 30 || upstream.some((file) => !planDoc(file) || file.endsWith("/SKILL.md") || !/^[\w./-]+$/.test(file)))
		return "full";
	if (upstream.length && !inert()) return "full";
	const intersection = upstream.filter((file) => candidate.includes(file));
	if (intersection.some((file) => !cosmetic(file))) return "full";
	return intersection.length ? "delta" : "unrelated";
}

// Read the limitations section up to the next result field. A list of only "none" is empty.
export function unverifiedOf(text: string): string | undefined {
	const lines = text.split("\n");
	const at = lines.findIndex((l) => limitationField.test(l));
	if (at < 0) return undefined;
	const list = [lines[at].replace(/^[^:]*:[*_`]*\s*/, "")];
	for (const l of lines.slice(at + 1)) {
		if (/^[*`\s]*(?:Reviewed input|SCORES|BLOCKING|VERDICT):/.test(l) || /^#/.test(l)) break;
		if (l.trim()) list.push(l);
		else if (list.join("").trim()) break;
	}
	const joined = list.join("\n").trim();
	return joined && !/^[-*\s]*none\.?$/i.test(joined) ? joined : undefined;
}
// Why a plan round is no pass, one entry per gap. A pass needs every expected seat (rule 1; a waived one is a gap) at
// PASS with no BLOCKING finding and the bar, each on the model it asked for.
export function planGaps(seats: any[], expected: string[], bar: number): string[] {
	return expected.flatMap((name) => {
		const s = seats.find((x) => x.seat === name);
		const c = s?.card;
		const why = !s
			? "not seated"
			: !s.verdict
				? "no answer"
				: !c
					? "no scorecard"
					: s.verdict !== "PASS" || c.blocking
						? `${c.total}/40, ${c.blocking} blocking`
						: c.total < bar
							? `${c.total}/40`
							: unexplained(s.attempts?.at(-1) ?? {});
		return why ? [`${name}: ${why}`] : [];
	});
}
// The PR's Plan: line: the decision, only when it binds to the latest plan round (run).
export function planLine(decision: any, run?: number): string {
	const split = decision?.outcome === "split";
	if (run === undefined) return split ? `Plan: split from ${decision.from} plan run ${decision.fromRun} (${decision.fromOutcome}), plan ${decision.plan}` : "Plan: none";
	if (split || decision?.run !== run) return `Plan: none for plan run ${run}`;
	if (decision.outcome === "override")
		return [`Plan: override of run ${run} on "${decision.words}"; open: ${decision.open.join("; ")}`, ...(decision.tasks ?? []).map((t: string) => `Plan task: ${t}`)].join("\n");
	const limits = decision.limits ? `; limits checked: ${decision.limits}` : "";
	return `Plan: pass run ${run} (${decision.seats.map((s: any) => `${s.seat} ${s.total}/40`).join(", ")})${limits}`;
}
// agy-review brackets each try with started and exit lines; a try with no exit line was cut short. Each try is judged
// by its own exit line, and only a cut-short one by the gate's timer or the operator's stop.
export function agyTries(stderr: string, effortOf: (model: string) => string, verdict: string | undefined, timerFired: boolean, stopped = false) {
	return [...stderr.matchAll(/^agy-review: attempt (\S+) started$/gm)].map(([, model]) => {
		const done = stderr.match(new RegExp(`^agy-review: attempt ${model.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} exit (\\d+) (\\d+)s$`, "m"));
		const exit = done ? +done[1] : undefined;
		return { model, effort: effortOf(model), exit, seconds: done ? +done[2] : undefined, outcome: tryOutcome(exit, verdict, timerFired, stopped) };
	});
}
// What one Codex or Claude process amounts to. Only Claude's own 529 is capacity, since a Codex transcript can quote the
// text it read, and an attempt that did not answer names no served model.
export function judge(
	runner: Runner,
	a: { why?: string; timedOut?: boolean; verdict?: string; diagnostic: string; served: string[] | null; servedEffort?: string },
) {
	const capacity = runner === "claude" && !!a.why && CAPACITY.test(a.diagnostic);
	return {
		capacity,
		outcome: outcome({ capacity, timedOut: a.timedOut, why: a.why, verdict: a.verdict }),
		served: a.why ? null : a.served,
		servedEffort: a.why ? undefined : a.servedEffort,
	};
}
// The served model that answered the request (Claude may list helper models beside it), else the first one named.
export const servedModel = (served: string[], requested = "") =>
	served.find((m) => m === requested || m.startsWith(`claude-${requested}-`)) ?? served[0];

const validVerdict = (v: string | undefined): Outcome | undefined => (v === "PASS" || v === "FAIL" ? v : undefined);
// One Codex or Claude process: failure evidence first (the 529 check reads a decoded Claude is_error), then its verdict.
export function outcome(a: { capacity?: boolean; timedOut?: boolean; why?: string; verdict?: string }): Outcome {
	if (a.capacity) return "capacity";
	if (a.timedOut) return "timeout";
	return (!a.why && validVerdict(a.verdict)) || "error";
}
// One agy try, from its own `exit <rc> <s>s` line: 7 capacity, 3 print timeout, 0 the seat's validated verdict, else
// error. With no exit line the try was cut short, and only the wrapper's evidence can say how: the operator's stop
// (cancelled, which says nothing about the model), the gate's timer, or neither.
export function tryOutcome(exit: number | undefined, verdict: string | undefined, timerFired: boolean, stopped = false): Outcome {
	if (exit === undefined) return stopped ? "cancelled" : timerFired ? "timeout" : "error";
	if (exit === 7) return "capacity";
	if (exit === 3) return "timeout";
	return (exit === 0 && validVerdict(verdict)) || "error";
}

// Why the attempt that gave a seat's verdict does not prove the model it asked for, or undefined when it does (AC5).
// agy and a command seat name no served model, and a receipt from before this check has no request; none can be checked.
export function unexplained(a: { runner?: Runner; requested?: string; effort?: string; served?: string[] | null; servedEffort?: string }) {
	if (!a.requested || a.runner === "agy" || a.runner === "command") return undefined;
	const served = a.served ?? [];
	if (!served.length) return `asked for ${a.requested} and its output names no model`;
	const alias = a.runner === "claude" && /^[a-z]+$/.test(a.requested);
	if (!(alias ? served.some((m) => m.startsWith(`claude-${a.requested}-`)) : served.includes(a.requested)))
		return `asked for ${a.requested} and was served ${served.join(", ")}`;
	if (a.runner === "codex" && a.servedEffort !== a.effort) return `asked for effort ${a.effort} and ran at ${a.servedEffort ?? "an unreported effort"}`;
	return undefined;
}

// Receipts from before the roster settings name a Claude seat fable or opus and joined served models with "+".
const CLAUDE_SEATS = ["claude", "fable", "opus"];
// A completed seat's reviewer as shown in Reviewers: the model that answered (an old Fable seat's fallback answered as
// opus), never Claude's helper models beside it.
export function reviewerName(seat: { seat: string; model?: string; attempts?: { seat?: string }[] }) {
	const [name = "", ...rest] = String(seat.model ?? "").split(" ");
	const asked = seat.attempts?.at(-1)?.seat ?? seat.seat;
	return name.includes("+") ? [servedModel(name.split("+"), asked), ...rest].join(" ") : String(seat.model ?? "");
}
// Every attempt in the receipts, stopped rounds included, one entry per agy try. A failure is charged to its request,
// an answer to the model that gave it, and only a Claude seat can be out of capacity, whatever an old receipt says.
export function seatEntries(receipts: any[]): SeatEntry[] {
	const entries: SeatEntry[] = [];
	for (const r of receipts.filter((r) => r.kind === "gate"))
		for (const a of r.seats.flatMap((s: any) => (s.attempts ?? []).filter((a: any) => !a.reusedFrom).map((a: any) => ({ seat: s.seat, ...a })))) {
			const [shown = "", ...rest] = String(a.model ?? "").split(" ");
			const effort = a.effort ?? rest.at(-1) ?? "?";
			const timer = a.timedOut ?? /ceiling/.test(a.why ?? "");
			// Only a Gemini seat has tries: the old gate parsed every runner's stderr, where a transcript can quote try lines.
			const tries = a.runner === "agy" || (!a.runner && a.seat === "gemini") ? (a.tries ?? []) : [];
			for (const t of tries)
				entries.push({ model: t.model, effort: t.effort ?? effort, outcome: t.outcome ?? tryOutcome(t.exit, a.why ? undefined : a.verdict, timer), seconds: t.seconds });
			if (tries.length) continue;
			const request = a.requested ?? (CLAUDE_SEATS.includes(a.seat) ? a.seat : shown.split("+")[0]);
			const served = a.requested ? (a.served ?? []) : shown.split("+");
			const claude = a.runner === "claude" || CLAUDE_SEATS.includes(a.seat);
			entries.push({
				model: !a.why && served.length ? servedModel(served, request) : request,
				effort,
				outcome: a.outcome ?? outcome({ capacity: claude && a.capacity, timedOut: timer, why: a.why, verdict: a.verdict }),
				seconds: Math.round((a.end - a.start) / 1000),
			});
		}
	return entries;
}

// Every attempt, grouped by model and effort in first-seen order: `<model> <effort> <outcome> <s|?>s, ...; ...`.
export function formatSeats(entries: SeatEntry[]): string {
	const groups = new Map<string, string[]>();
	for (const e of entries) groups.set(`${e.model} ${e.effort}`, [...(groups.get(`${e.model} ${e.effort}`) ?? []), `${e.outcome} ${e.seconds ?? "?"}s`]);
	return [...groups].map(([key, xs]) => `${key} ${xs.join(", ")}`).join("; ") || "none";
}
export function parseSeats(line: string): SeatEntry[] | undefined {
	if (line.trim() === "none") return [];
	const entries: SeatEntry[] = [];
	for (const group of line.split(";")) {
		const [, model, effort, attempts] = group.trim().match(/^(\S+) (\S+) (.+)$/) ?? [];
		if (!attempts) return undefined;
		for (const item of attempts.split(",")) {
			const [, outcome, seconds] = item.trim().match(/^(PASS|FAIL|timeout|capacity|error|cancelled) (\d+|\?)s$/) ?? [];
			if (!outcome) return undefined;
			entries.push({ model, effort, outcome: outcome as Outcome, seconds: seconds === "?" ? undefined : +seconds });
		}
	}
	return entries;
}

export const median = (xs: number[]) => {
	const s = [...xs].sort((a, b) => a - b);
	const m = Math.floor(s.length / 2);
	return s.length ? (s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2) : Number.NaN;
};
// Per model and effort across PRs' Seats lines, medians over attempts with a known duration; no line is unparsed.
export function summarize(lines: (string | undefined)[]) {
	const rows = new Map<string, { model: string; effort: string; prs: number; outcomes: Record<Outcome, number>; all: number[]; answered: number[] }>();
	let unparsed = 0;
	for (const line of lines) {
		const entries = line === undefined ? undefined : parseSeats(line);
		if (!entries) {
			unparsed++;
			continue;
		}
		for (const e of entries) {
			const key = `${e.model} ${e.effort}`;
			const row = rows.get(key) ?? { model: e.model, effort: e.effort, prs: 0, outcomes: { PASS: 0, FAIL: 0, timeout: 0, capacity: 0, error: 0, cancelled: 0 }, all: [], answered: [] };
			rows.set(key, row);
			row.outcomes[e.outcome]++;
			if (e.seconds === undefined) continue;
			row.all.push(e.seconds);
			if (e.outcome === "PASS" || e.outcome === "FAIL") row.answered.push(e.seconds);
		}
		for (const key of new Set(entries.map((e) => `${e.model} ${e.effort}`))) rows.get(key)!.prs++;
	}
	return {
		unparsed,
		rows: [...rows.values()].map(({ all, answered, ...row }) => ({
			...row,
			attempts: Object.values(row.outcomes).reduce((a, b) => a + b, 0),
			median: median(all),
			answeredMedian: median(answered),
		})),
	};
}

// A precheck run a later one may start from (SKILL.md stage 4): not void, nothing red or unattributed, no step skipped
// for a stale install, the time budget (the unit fallback's "files left to CI" aside) or earlier-red files not rerun,
// and either full or started from exactly one such earlier run on its fork point, so every chain reaches a clean full
// run and no outstanding failure is carried forward.
export const neutralSkips = (r: any): boolean =>
	(r?.skipped ?? []).every((s: string) => /files left to CI/.test(s) || !/stale install|time budget|not rerun/.test(s));
// The latest earlier run on a tree with a step red that the last run skipped (SKILL.md stage 4): a skipped step proves
// nothing about a failure, so only the last run rerunning it clears it. A skip names its step, then its reason.
export function skippedRed(earlier: { start: number; red: string[] }[], skipped: string[]): { step: string; start: number } | undefined {
	for (const run of [...earlier].reverse()) {
		const step = run.red.find((name) => skipped.some((s) => s === name || s.startsWith(`${name} (`)));
		if (step) return { step, start: run.start };
	}
}
export const cleanStart = (r: any, runs: any[] = []): boolean => {
	if (r?.kind !== "precheck" || r.void || (r.red ?? []).length || r.unattributed || !neutralSkips(r)) return false;
	if (r.since === undefined) return true;
	const from = runs.filter((x) => x?.kind === "precheck" && x.start === r.since && x.base === r.base && x.policy === r.policy);
	return from.length === 1 && from[0].start < r.start && cleanStart(from[0], runs);
};

// Only a plan file can carry a wording fix closed by the orchestrator (SKILL.md rule 8); other docs can be program input.
export const planDocIn = (plansDir: string) => (p: string) => p.startsWith(`${plansDir.replace(/\/+$/, "")}/`) && p.endsWith(".md");
// Whether line n (1-based) of a plan lies in its "## Acceptance criteria" section, after the heading and up to the next
// "## " heading or the end: the only lines a closure may cite as the agreed criterion (SKILL.md rule 8).
export function acceptanceLine(lines: string[], n: number): boolean {
	const head = lines.findIndex((l) => /^## Acceptance criteria\b/.test(l));
	const next = lines.findIndex((l, i) => i > head && /^## /.test(l));
	return head >= 0 && n > head + 1 && n <= (next < 0 ? lines.length : next) && !!lines[n - 1]?.trim();
}
// A plan's "## Acceptance criteria" section, undefined when it is missing or empty, so two missing sections never match.
export function criteriaOf(lines: string[]): string | undefined {
	const head = lines.findIndex((l) => /^## Acceptance criteria\b/.test(l));
	const next = lines.findIndex((l, i) => i > head && /^## /.test(l));
	const section = head < 0 ? "" : lines.slice(head + 1, next < 0 ? lines.length : next).join("\n").trim();
	return section || undefined;
}
// The names a delta review lists callers for (SKILL.md rule 8): each hunk header's enclosing declaration and the
// top-level declarations its changed lines add or remove, never an indented local.
export function changedNames(diff: string): string[] {
	const decl = /^(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:function\*?|const|let|class)\s+([A-Za-z_$][\w$]*)/;
	const names = new Set<string>();
	for (const line of diff.split("\n")) {
		const text = line.startsWith("@@") ? (line.match(/^@@[^@]*@@\s?(.*)$/)?.[1] ?? "") : /^[+-](?![+-]{2} )/.test(line) ? line.slice(1) : "";
		const name = text.match(decl)?.[1];
		if (name) names.add(name);
	}
	return [...names];
}
// A delta round's diff as shown to the seats (SKILL.md rule 8), bounded three ways: at most `maxLines` lines, each cut
// at `maxLine` characters, and no more than `maxChars` in all. `more` counts the lines left out and `clipped` the lines
// cut short, so the input can say what a reviewer must read from git instead.
export function clipDiff(lines: string[], maxLines: number, maxLine: number, maxChars: number): { lines: string[]; more: number; clipped: number } {
	const kept: string[] = [];
	let clipped = 0;
	let size = 0;
	for (const line of lines.slice(0, maxLines)) {
		const cut = line.length > maxLine;
		const text = cut ? `${line.slice(0, maxLine)} … ${line.length - maxLine} more characters` : line;
		if (size + text.length > maxChars) break;
		size += text.length + 1;
		kept.push(text);
		if (cut) clipped++;
	}
	return { lines: kept, more: lines.length - kept.length, clipped };
}
// A capped caller list's order (SKILL.md rule 8): non-test files before tests, a test being what the testFiles setting
// matches, by each hit's path, else as git grep listed them. A pointer, not a claim that every live caller is in the cap.
export const orderHits = (hits: string[], testOnly: (p: string) => boolean): string[] => {
	const isTest = (h: string) => testOnly(h.slice(0, h.indexOf(":")));
	return [...hits.filter((h) => !isTest(h)), ...hits.filter(isTest)];
};
// Why the orchestrator may not close the latest diff round's open findings without a reviewer (SKILL.md rule 8), from
// facts gate.ts read: one seat answered FAIL and another passed; the dissenter's findings are all readable; the change
// since the round is plan files that no non-Markdown file names (readers); one entry per finding whose criterion still
// reads as decided, whose corrected line is an added one and whose code line is a reviewed, non-blank line of code; every
// changed hunk cited. None means it may close.
export function closeRefusals(a: {
	seats: { seat: string; verdict?: string; findings?: string[]; declared?: number }[];
	hunks: Record<string, [number, number][]>;
	readers?: Record<string, string[]>;
	planDoc: (p: string) => boolean;
	entries: { finding: string; bound: boolean; criterion: boolean; corrected: [string, number]; code: [string, boolean]; why: string }[];
}): string[] {
	const why: string[] = [];
	const dissent = a.seats.filter((s) => s.verdict !== "PASS");
	if (dissent.length !== 1 || dissent[0].verdict !== "FAIL" || !a.seats.some((s) => s.verdict === "PASS"))
		why.push("closing needs exactly one seat that answered FAIL and another that passed");
	const d = dissent.length === 1 ? dissent[0] : undefined;
	if (d && (!d.findings?.length || d.findings.length !== d.declared))
		why.push(`${d.seat}'s BLOCKING findings cannot all be read (${d.findings?.length ?? "no review"} lines, count ${d.declared ?? "none"})`);
	const open = d?.findings?.map((_, i) => `${d.seat} ${i + 1}`) ?? [];
	const named = a.entries.map((e) => e.finding);
	for (const f of open) if (named.filter((n) => n === f).length !== 1) why.push(`${f} needs exactly one entry`);
	for (const n of named) if (!open.includes(n)) why.push(`${n} is not an open finding`);
	if (!Object.keys(a.hunks).length) why.push("nothing changed since the round");
	for (const p of Object.keys(a.hunks)) {
		if (!a.planDoc(p)) why.push(`${p} is not a plan file; send the change to review`);
		else if (a.readers?.[p]?.length) why.push(`${p} is read by ${a.readers[p].join(", ")}; send the change to review`);
	}
	// A hunk's added lines; a pure deletion adds none, so it can only go to review.
	const within = (line: number, [s, c]: [number, number]) => line >= s && line < s + c;
	for (const e of a.entries) {
		if (!e.bound) why.push(`${e.finding}: its criterion is not a line of the ticket plan's "## Acceptance criteria"`);
		if (!e.criterion) why.push(`${e.finding}: its criterion no longer reads as decided; a changed requirement goes to review`);
		if (!(a.hunks[e.corrected[0]] ?? []).some((h) => within(e.corrected[1], h))) why.push(`${e.finding}: ${e.corrected.join(":")} is not a changed line`);
		if (/\.md$/.test(e.code[0]) || !e.code[1]) why.push(`${e.finding}: ${e.code[0]} is not a reviewed line of code`);
		if (!e.why.trim()) why.push(`${e.finding}: no why`);
	}
	for (const [p, hs] of Object.entries(a.hunks))
		for (const h of hs) if (!a.entries.some((e) => e.corrected[0] === p && within(e.corrected[1], h))) why.push(`${p}:${h[0]} changed and no entry cites it`);
	return why;
}
// SKILL.md rule 7: the latest counted diff round, when it is a delta round with a failing seat, which the next diff round
// answers first unless the orchestrator closed it. Rule 8 limits a delta's BLOCKING findings to lines it changed, a caller it
// broke, or a finding it left open.
export function pendingRule7(receipts: any[]): { run: number; seats: string[] } | undefined {
	const last = receipts.filter((r) => r.kind === "gate" && r.stage === "diff" && !r.void && !r.cancelled && r.seats.every((s: { verdict?: string }) => s.verdict)).at(-1);
	const seats: string[] = last?.delta ? last.seats.filter((s: { verdict?: string }) => s.verdict === "FAIL").map((s: { seat: string }) => s.seat) : [];
	if (!seats.length || receipts.some((r) => r.kind === "close" && r.run === last.run)) return undefined;
	return { run: last.run, seats };
}
// The cap (SKILL.md rule 8): the last `after` counted rounds of a stage after its last orchestrator closure, when each had a failing seat.
export const countedRounds = (receipts: any[], stage: string) =>
	receipts.filter((r) => r.kind === "gate" && r.stage === stage && !r.void && !r.cancelled && r.seats.every((s: { verdict?: string }) => s.verdict));
// A round in which a seat answered FAIL is a failed round even when it did not complete (stopped, void, or another seat
// unanswered). Otherwise stopping a round at its first FAIL would buy a fresh try that the cap never counts.
export const failedAnyway = (r: any): boolean =>
	(r.seats ?? []).some((s: any) => s.verdict === "FAIL" || (s.attempts ?? []).some((a: any) => a.verdict === "FAIL" && !a.why));
export function answeredRepair(events: any[], referralTime: number) {
	const asks = events.filter(r => r.event === "asked");
	return Number.isFinite(referralTime) && asks.length === 1 && asks[0].reason === "repair" &&
		asks[0].start >= referralTime && events.slice(events.indexOf(asks[0]) + 1).some(r => r.event === "answered");
}
export function canReread(failed: { tree: string; base: string; author: string }, base: string, tree: string, author: string, flags: string[]) {
	return failed.base === base && failed.tree === tree && failed.author === author &&
		!["--delta", "--waive", "--cap-decision"].some(f => flags.includes(f));
}
export function capRuns(receipts: any[], stage: string, after = 2): number[] | undefined {
	receipts = receipts.slice(receipts.findLastIndex(r => r.kind === "decision") + 1);
	const counted = new Set(countedRounds(receipts, stage));
	const rounds = receipts.filter((r) => r.kind === "gate" && r.stage === stage && (counted.has(r) || failedAnyway(r)));
	const closed = new Set(receipts.filter((r) => r.kind === "close" && r.stage === stage).map((r) => r.run));
	const since = rounds.slice(rounds.map((r) => closed.has(r.run)).lastIndexOf(true) + 1).slice(-after);
	return since.length === after && since.every(failedAnyway) ? since.map((r) => r.run) : undefined;
}
// The last failure of the stage's latest capped run of rounds, when a decision can be made on it: one author and one
// plan decision throughout, every expected seat (rule 1) answering on the model it asked for. An uncounted attempt
// after it keeps it, so a decision can rerun that attempt.
export function capSource(rows: any[], stage: Stage, expected: (author: string) => string[] | undefined, after = 2) {
	const runs = capRuns(rows, stage, after);
	const rounds = (runs ?? []).map((run) => rows.find((r) => r.kind === "gate" && r.stage === stage && r.run === run));
	const [first, last] = [rounds[0], rounds.at(-1)];
	if (!first || !last) return undefined;
	if (rounds.some((r) => r.author !== last.author || r.decision !== last.decision)) return undefined;
	if (rows.slice(rows.indexOf(first), rows.indexOf(last)).some((r) => r.kind === "decision")) return undefined;
	const plan = rows.filter((r) => r.kind === "decision").at(-1);
	if (stage === "diff" ? !plan || plan.start !== last.decision : plan?.run === last.run) return undefined;
	const seats = expected(last.author);
	if (!seats) return undefined;
	for (const round of rounds) {
		// A decider reads whole reviews, so a round that did not complete leaves the decision to the owner.
		if (round.void || round.cancelled) return undefined;
		if (round.seats.length !== seats.length || !seats.every((name) => round.seats.some((s: any) => s.seat === name))) return undefined;
		if (round.seats.some((s: any) => !["PASS", "FAIL"].includes(s.verdict) || !s.attempts?.at(-1)?.requested ||
			unexplained(s.attempts.at(-1)) || (stage === "plan" && !s.card))) return undefined;
	}
	return last;
}
// The test files a CI job log names as failing (vitest's " FAIL  [project] <path>" lines), once each.
export const failingFiles = (log: string): string[] => [
	...new Set(
		[...log.replace(/\x1b\[[0-9;]*m/g, "").matchAll(/ FAIL\s+(?:\S+\s+)?((?:[\w.@()[\]-]+\/)+[\w.@()[\]-]+\.(?:test|spec)\.[cm]?[jt]sx?)/g)].map((m) => m[1]),
	),
];
// Precheck's slice order (SKILL.md stage 4), each group in the plan's order: 1 files red earlier on this fork point, 2 the
// change's, 3 files at least two failed CI runs named (most first), 4 the files precheck.tests.first matches, 5 the rest,
// and 6 last, files another worktree's precheck saw fail lately, which outranks 1 unless the file is in the change. A plan
// that does not fit keeps groups 1-4 only and leaves the rest to CI.
export function riskOrder(
	files: string[],
	o: { earlier: string[]; changed: Set<string>; fails: Map<string, number>; last: Set<string>; fits: boolean; first?: (f: string) => boolean },
): string[] {
	const earlier = new Set(o.earlier);
	const runs = (f: string) => o.fails.get(f) ?? 0;
	const group = (f: string) => {
		if (o.last.has(f) && !o.changed.has(f)) return 6;
		if (earlier.has(f)) return 1;
		if (o.changed.has(f)) return 2;
		if (runs(f) >= 2) return 3;
		return o.first?.(f) ? 4 : 5;
	};
	return [...new Set([...o.earlier, ...files])]
		.filter((f) => o.fits || group(f) <= 4)
		.sort((a, b) => group(a) - group(b) || (group(a) === 3 ? runs(b) - runs(a) : 0));
}

// Per delivery. A duplicate mark keeps its first time; an unanswered question is never given an invented end.
export function timingSummary(rows: { kind: string; event?: string; id?: string; start: number }[]) {
	const marks = rows.filter(r => r.kind === "clock" && Number.isFinite(r.start)).sort((a, b) => a.start - b.start);
	if (!marks.length) return undefined;
	const cutoff = marks.find(r => r.event === "pr-open")?.start ?? Infinity;
	const intervals = { owner: [] as number[][], pause: [] as number[][] };
	let pending = 0, unmatched = 0;
	for (const [open, close, category] of [["asked", "answered", "owner"], ["paused", "resumed", "pause"]] as const) {
		const starts = new Map<string, number>(), ends = new Map<string, number>();
		for (const mark of marks) {
			const times = mark.event === open ? starts : mark.event === close ? ends : undefined;
			if (mark.id && times && !times.has(mark.id)) times.set(mark.id, mark.start);
		}
		for (const [id, begin] of starts) {
			if (begin > cutoff) continue;
			const end = ends.get(id);
			if (end === undefined) pending++;
			else if (end < begin) unmatched++;
			else intervals[category].push([begin, Math.min(cutoff, end)]);
		}
		for (const [id, end] of ends) if (end <= cutoff && (starts.get(id) ?? Infinity) > cutoff) unmatched++;
	}
	function duration(spans: number[][]) {
		let last = -Infinity, total = 0;
		for (const [begin, end] of spans.sort((a, b) => a[0] - b[0])) {
			total += Math.max(0, end - Math.max(begin, last));
			last = Math.max(last, end);
		}
		return total;
	}
	return {
		ownerMs: duration(intervals.owner), pausedMs: duration(intervals.pause),
		unionMs: duration([...intervals.owner, ...intervals.pause]), pending, unmatched, prOpened: Number.isFinite(cutoff)
	};
}
