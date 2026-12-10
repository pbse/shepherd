import { readFileSync } from "node:fs";
import { describe, expect, it } from "bun:test";
import { capOptions, chooseAtCap, ownerRepairProof, readChoiceOrder } from "./cap-decision";
import { policyOf } from "./config";
import {
	planLimitAllowsHandoff,
	rebaseImpact,
	capSource,
	checksVerdict,
	countCheck,
	countedRounds,
	agyListing,
	lineListing,
	seatSpec,
	splitWords,
	agyTries,
	blockingFindings,
	CAPACITY,
	answeredRepair,
	capRuns,
	acceptanceLine,
	changedNames,
	cleanStart,
	timingSummary,
	skippedRed,
	orderHits,
	clipDiff,
	pendingRule7,
	closeRefusals as refusals,
	criteriaOf,
	codexListing,
	failingFiles,
	formatSeats,
	judge,
	loadSettings,
	matcher,
	expectedSeats,
	planDocIn,
	outcome,
	planCard,
	planGaps,
	planLine,
	readOutput,
	resolve,
	reviewerName,
	riskOrder,
	seatEntries,
	servedModel,
	type Stage,
	summarize,
	unexplained,
	unverifiedOf,
	reviewAccess,
	verdictOf,
} from "./roster";

// Trimmed copies of real listings: ~/.codex/models_cache.json and `agy models`.
const levels = (s: string) => s.split(" ").map((effort) => ({ effort }));
const ALL = "low medium high xhigh max ultra";
const ROWS = [
	{ slug: "gpt-6.2-sol", visibility: "list", supported_reasoning_levels: levels(ALL) },
	{ slug: "gpt-6.2-astra", visibility: "list", supported_reasoning_levels: levels(ALL) },
	{ slug: "gpt-reserve", visibility: "hide", supported_reasoning_levels: levels("low medium high xhigh max") },
	{ slug: "gpt-6.1-sol", visibility: "list", supported_reasoning_levels: levels(ALL) },
	{ slug: "gpt-6-sol", visibility: "list", supported_reasoning_levels: levels(ALL) },
	{ slug: "gpt-6-luna", visibility: "list", supported_reasoning_levels: levels("low medium high xhigh max") },
	{ slug: "gpt-5.6-sol", visibility: "list", supported_reasoning_levels: levels(ALL) },
];
const codex = (rows = ROWS) => codexListing(JSON.stringify({ models: rows }));
const agy = agyListing(
	"Fetching available models...\n" +
		["carbon-high", "carbon-medium", "hydrogen-high", "hydrogen-xhigh", "neon-high", "argon-high", "argon-medium"].map((m) => `gemini-4-${m}\tGemini 4 ${m}`).join("\n") +
		"\ngemini-3.8-flash-medium\tGemini 3.8 Flash (Medium)\n",
);
const defaults = JSON.parse(readFileSync(new URL("../shepherd.defaults.json", import.meta.url), "utf8"));
const testOnly = matcher(defaults.testFiles);
const THRESHOLDS = { accept: 0.6, acceptImplement: 0.9, margin: 0.2 };

describe("roster resolution", () => {
	it("resolves the defaults to the newest listed version of each family", () => {
		const roster = loadSettings(defaults);
		const id = (stage: Stage, seat: string, fallback = false) => {
			const s = roster[stage].seats[seat];
			const model = fallback ? s.fallback?.model ?? "" : s.model;
			const effort = (fallback && s.fallback?.effort) || s.effort;
			return resolve(s.runner, model, effort, s.runner === "agy" ? agy : codex());
		};
		expect([id("plan", "codex"), id("plan", "gemini"), id("plan", "gemini", true), id("plan", "claude")]).toEqual([
			{ id: "gpt-6.2-astra" },
			{ id: "gemini-4-neon-high" },
			{ id: "gemini-4-argon-medium" },
			{ id: "fable" },
		]);
		expect([id("diff", "codex"), id("diff", "gemini"), id("diff", "gemini", true), id("diff", "claude")]).toEqual([
			{ id: "gpt-6.2-sol" },
			{ id: "gemini-4-neon-high" },
			{ id: "gemini-4-argon-medium" },
			{ id: "opus" },
		]);
	});
	it("picks a newer listed version with no settings change, and never a hidden one", () => {
		const row = (slug: string, visibility: string) => ({ slug, visibility, supported_reasoning_levels: levels(ALL) });
		expect(resolve("codex", "gpt-*-sol", "high", codex([...ROWS, row("gpt-6.3-sol", "list")]))).toEqual({ id: "gpt-6.3-sol" });
		expect(resolve("codex", "gpt-*-sol", "high", codex([...ROWS, row("gpt-6.4-sol", "hide")]))).toEqual({ id: "gpt-6.2-sol" });
	});
	it("refuses before a round what a runner's own list disproves", () => {
		expect(resolve("codex", "gpt-*-luna", "ultra", codex())).toEqual({ error: expect.stringMatching(/^gpt-6-luna has no effort ultra/) });
		expect(resolve("agy", "gemini-*-argon", "xhigh", agy)).toEqual({ error: "agy lists neither gemini-*-argon-xhigh nor gemini-*-argon" });
		expect(resolve("claude", "Fable 5", "medium")).toHaveProperty("error");
		expect(resolve("claude", "opus", "ultra")).toHaveProperty("error");
	});
});

describe("settings", () => {
	it("seats any model agy lists, in that model's own family", () => {
		// agy names most models with their effort and some without, and serves more than one family.
		const listed = ["gemini-4-neon-high", "gemini-5-neon-high", "gemini-pro-orchestrator", "claude-opus-5-5-high"].map((id) => ({ id }));
		expect(resolve("agy", "gemini-*-neon", "high", listed)).toEqual({ id: "gemini-5-neon-high" });
		expect(resolve("agy", "gemini-pro-orchestrator", "high", listed)).toEqual({ id: "gemini-pro-orchestrator" });
		expect(resolve("agy", "claude-opus-5-5", "high", listed)).toEqual({ id: "claude-opus-5-5-high" });
		const gemini = (seat: object) => loadSettings(defaults, { diff: { seats: { gemini: seat } } });
		expect(gemini({}).diff.seats.gemini.family).toBe("google");
		// A Claude model through agy is an anthropic reviewer: it never reviews Claude's work, whatever the seat is called.
		const claudeOnAgy = gemini({ model: "claude-opus-*", fallback: null });
		expect(claudeOnAgy.diff.seats.gemini.family).toBe("anthropic");
		expect(expectedSeats(claudeOnAgy, "diff", "claude")).toEqual({ error: expect.stringContaining("needs 2 reviewers outside the anthropic family") });
		expect(expectedSeats(claudeOnAgy, "diff", "codex")).toEqual(["gemini", "claude"]);
		expect(() => gemini({ model: "claude-opus-*", family: "google", fallback: null })).toThrow(/diff\.seats\.gemini\.family: claude-opus-\* is a model of the anthropic family/);
		expect(() => gemini({ model: "claude-opus-*" })).toThrow(/diff\.seats\.gemini\.fallback\.model: gemini-\*-argon is a model of the google family/);
		// A seat's environment is names and strings.
		expect(gemini({ env: { AGY_ADC_AUTH: "1" } }).diff.seats.gemini.env).toEqual({ AGY_ADC_AUTH: "1" });
		expect(() => gemini({ env: { "BAD NAME": "1" } })).toThrow(/diff\.seats\.gemini\.env: must be an object of environment variable names/);
		expect(() => gemini({ env: { N: 1 } })).toThrow(/diff\.seats\.gemini\.env: must be/);
	});
	it("gives a seat defined by its own command the same checks as a built-in runner", () => {
		const seat = { runner: "command", family: "google", model: "gem-*-pro", effort: "high", minutes: 5, command: ["my-cli", "{model}"] };
		const own = (more: object) => loadSettings(defaults, { diff: { seats: { mine: { ...seat, ...more } } } }).diff.seats.mine;
		// Its own list resolves a pattern and refuses a model the program cannot run; IDs keep the program's own shape.
		const listed = lineListing("Fetching...\ngem-2-pro\tGem 2 Pro\ngem-3-pro  (preview)\nqwen2.5-coder:32b\ngoogle/gem-9-flash\n\n");
		expect(listed.map((m) => m.id)).toEqual(["Fetching...", "gem-2-pro", "gem-3-pro", "qwen2.5-coder:32b", "google/gem-9-flash"]);
		expect(resolve("command", "gem-*-pro", "high", listed)).toEqual({ id: "gem-3-pro" });
		expect(resolve("command", "qwen2.5-coder:32b", "high", listed)).toEqual({ id: "qwen2.5-coder:32b" });
		expect(resolve("command", "gem-*-ultra", "high", listed)).toEqual({ error: "the seat's models command lists no gem-*-ultra" });
		// Without a list the model is passed as written, so a pattern is refused rather than handed to the program.
		expect(resolve("command", "gem-3-pro", "high")).toEqual({ id: "gem-3-pro" });
		expect(resolve("command", "gem-*-pro", "high")).toEqual({ error: expect.stringContaining('has no "models" command') });
		expect(own({ models: ["my-cli", "models"], fallback: { model: "gem-*-flash" } })).toMatchObject({ models: ["my-cli", "models"], fallback: { model: "gem-*-flash" } });
		expect(() => own({ models: [] })).toThrow(/diff\.seats\.mine\.models: must be a command/);
		expect(() => loadSettings(defaults, { diff: { seats: { codex: { models: ["codex", "models"] } } } })).toThrow(/diff\.seats\.codex\.models: is for the command runner/);
	});
	it("reads a seat written as words or as an object, for shepherd init --seat", () => {
		expect(splitWords(`a "b c" d\\ e 'f "g"' h="i j"  `)).toEqual(["a", "b c", "d e", 'f "g"', "h=i j"]);
		expect(() => splitWords('a "b')).toThrow(/unclosed "/);
		expect(splitWords('"cost \\$5 \\"now\\" c:\\dir" \'it\\$\'')).toEqual(['cost $5 "now" c:\\dir', "it\\$"]);
		const words = seatSpec(`name=gemini family=google model=gem-3-pro command="my-cli --model {model} --note 'a b' {promptFile}" models="my-cli models" fallback.minutes=5 fallback=gem-3-flash env.PROFILE=review minutes=25 stage=plan first`);
		expect(words).toEqual({ name: "gemini", stages: ["plan"], first: true, seat: {
			family: "google", model: "gem-3-pro", runner: "command", minutes: 25, command: ["my-cli", "--model", "{model}", "--note", "a b", "{promptFile}"],
			models: ["my-cli", "models"], fallback: { model: "gem-3-flash", minutes: 5 }, env: { PROFILE: "review" },
		} });
		// The same seat as an object carries any setting a seat has; a built-in runner needs no command.
		expect(seatSpec({ name: "deep", stage: "diff", runner: "agy", model: "gemini-pro-orchestrator", fallback: null })).toEqual({ name: "deep", stages: ["diff"], first: false, seat: { runner: "agy", model: "gemini-pro-orchestrator", fallback: null } });
		expect(seatSpec("name=codex fallback=none").seat).toEqual({ fallback: null });
		expect(seatSpec("name=x model=m stage=both").stages).toEqual(["plan", "diff"]);
		for (const [bad, why] of [["family=google", /needs name=/], ["name=x", /needs at least one setting/], ["name=x colour=red", /unknown field colour/], ["name=x model", /model needs a value/], ["name=x model=m stage=merge", /stage is plan, diff or both/]] as const)
			expect(() => seatSpec(bad)).toThrow(why);
		// What the words give is settings: the loader accepts it as it stands.
		expect(loadSettings(defaults, { plan: { seats: { gemini: { ...words.seat, effort: "high" } } } }).plan.seats.gemini.command?.[0]).toBe("my-cli");
		// A later file's null drops what an earlier one gave the seat for another program.
		const back = loadSettings(defaults, { plan: { seats: { gemini: { ...words.seat, effort: "high" } } } }, { plan: { seats: { gemini: { runner: "agy", family: "google", model: "gemini-*-neon", command: null, models: null, env: null, fallback: null } } } });
		expect(back.plan.seats.gemini).toEqual({ family: "google", runner: "agy", model: "gemini-*-neon", effort: "high", minutes: 25 });
	});
	it("merges overrides field by field and refuses a setting that breaks a rule", () => {
		const s = loadSettings(defaults, { diff: { seats: { codex: { effort: "medium" } } }, plan: { seats: { gemini: { fallback: null } } } });
		expect(s.diff.seats.codex).toEqual({ ...defaults.diff.seats.codex, family: "openai", effort: "medium" });
		expect(s.plan.seats.gemini.fallback).toBeUndefined();
		// A later layer wins: the repository's file, then the user's.
		expect(loadSettings(defaults, { plan: { bar: 36 } }, { plan: { bar: 39 } }).plan.bar).toBe(39);
		expect(() => loadSettings(defaults, { diff: { seats: { gemini: { efort: "xhigh" } } } })).toThrow(/diff\.seats\.gemini\.efort: unknown key/);
		expect(() => loadSettings(defaults, { plan: { seats: { gemini: { minutes: 0 } } } })).toThrow(/plan\.seats\.gemini\.minutes: must be a positive whole number/);
		expect(() => loadSettings(defaults, { plan: { seats: { codex: { fallback: { model: "gpt-*-sol" } } } } })).toThrow(/no fallback/);
		expect(() => loadSettings(defaults, { plan: { seats: { local: { runner: "command", model: "x", effort: "high", minutes: 5, command: ["review"] } } } })).toThrow(/plan\.seats\.local\.family: missing/);
		expect(() => loadSettings(defaults, { generated: [{ paths: ["a.json"], step: "gen" }] })).toThrow(/must name a precheck step/);
		expect(() => loadSettings(defaults, { bas: "trunk" })).toThrow(/\(top\)\.bas: unknown key/);
		// A team pins one vetted Shepherd revision. A later file's null removes the pin, and the pin shows in the policy.
		expect(loadSettings(defaults, { skill: { ref: "v1.4.0" } }).skill).toEqual({ ref: "v1.4.0" });
		expect(loadSettings(defaults, { skill: { ref: "v1.4.0" } }, { skill: null }).skill).toBeUndefined();
		expect(() => loadSettings(defaults, { skill: { ref: "--upload-pack=x" } })).toThrow(/skill\.ref: must be a tag or a commit/);
		expect(policyOf(loadSettings(defaults, { skill: { ref: "v1.4.0" } }), loadSettings(defaults)).changed).toEqual(["skill.ref"]);
	});
	it("names the review policy by one hash and lists what differs from the defaults", () => {
		const base = loadSettings(defaults);
		expect(policyOf(base, base)).toEqual({ hash: expect.stringMatching(/^[0-9a-f]{10}$/), changed: [] });
		const weaker = loadSettings(defaults, { plan: { bar: 30, seats: { gemini: null } }, decision: { by: "owner" }, merge: { maxBehind: null } });
		expect(policyOf(weaker, base).hash).not.toBe(policyOf(base, base).hash);
		expect(policyOf(weaker, base).changed.sort()).toEqual(["decision.by", "merge.maxBehind", "plan.bar", "plan.order", "plan.seats.gemini"]);
		// What does not change a review does not change the policy: the merge command, the tracker, the paths.
		expect(policyOf(loadSettings(defaults, { tracker: { kind: "github" }, plansDir: "plans", merge: { command: "queue {pr}" } }), base)).toEqual(policyOf(base, base));
		// A family written two ways could review its own work, so it is refused.
		expect(() => loadSettings(defaults, { authors: { claude: "Anthropic" } })).toThrow(/lower case/);
	});
	it("seats the first reviewers outside the author's family, as many as the stage asks for", () => {
		const s = loadSettings(defaults);
		expect(expectedSeats(s, "plan", "claude")).toEqual(["gemini", "codex"]);
		expect(expectedSeats(s, "diff", "codex")).toEqual(["gemini", "claude"]);
		expect(expectedSeats(s, "plan", "gemini")).toHaveProperty("error");
		// A third family may orchestrate, a stage may seat one reviewer or three, and a seat may be any command.
		const local = { family: "local", runner: "command", model: "qwen", effort: "high", minutes: 10, command: ["review", "{promptFile}"] };
		const wide = loadSettings(defaults, { authors: { gemini: "google" }, plan: { count: 1 }, diff: { count: 3, order: ["local", "codex", "claude", "gemini"], seats: { local } } });
		expect(expectedSeats(wide, "plan", "gemini")).toEqual(["codex"]);
		expect(expectedSeats(wide, "diff", "gemini")).toEqual(["local", "codex", "claude"]);
		expect(expectedSeats(wide, "diff", "claude")).toEqual(["local", "codex", "gemini"]);
		expect(resolve("command", "qwen", "high")).toEqual({ id: "qwen" });
		expect(unexplained({ runner: "command", requested: "qwen", served: null })).toBeUndefined();
		// Removing a seat can leave a stage short of reviewers, which the round refuses.
		expect(expectedSeats(loadSettings(defaults, { plan: { seats: { gemini: null } } }), "plan", "claude")).toHaveProperty("error");
		expect(() => loadSettings(defaults, { diff: { order: ["codex"] } })).toThrow(/diff\.order/);
	});
});

describe("what ran", () => {
	it("explains a 529 fallback to opus, and refuses a substitution or a verdict with no identity", () => {
		const fable = readOutput("claude", '{"is_error":true,"result":"API Error: 529 Overloaded"}', "");
		expect(fable.served).toBeNull();
		expect(outcome({ capacity: CAPACITY.test(fable.diagnostic), why: "exit 0" })).toBe("capacity");
		const opus = readOutput("claude", JSON.stringify({ result: "Fine.\nVERDICT: PASS", modelUsage: { "claude-opus-5-5": {} } }), "");
		expect(verdictOf(opus.text).verdict).toBe("PASS");
		expect(unexplained({ runner: "claude", requested: "opus", served: opus.served })).toBeUndefined();
		expect(unexplained({ runner: "claude", requested: "fable", served: ["claude-opus-5-5"] })).toMatch(/asked for fable and was served/);
		expect(unexplained({ runner: "claude", requested: "fable", served: null })).toMatch(/names no model/);
		const banner = readOutput("codex", "VERDICT: PASS", "OpenAI Codex v0.169.0\n--------\nmodel: gpt-6.2-astra\nreasoning effort: medium\n");
		expect(unexplained({ runner: "codex", requested: "gpt-6.2-sol", effort: "high", ...banner })).toMatch(/was served gpt-6.2-astra/);
		expect(unexplained({ runner: "codex", requested: "gpt-6.2-astra", effort: "medium", ...banner })).toBeUndefined();
		expect(unexplained({ runner: "agy", requested: "gemini-4-hydrogen-xhigh", served: null })).toBeUndefined();
	});
	it("takes capacity only from Claude's own error, names no model for an unanswered attempt, and skips helper models", () => {
		// A Codex reviewer that read this plan, which quotes the 529 text, then hit its time limit.
		const codexTimeout = judge("codex", { why: "hit its 30-minute ceiling", timedOut: true, diagnostic: "model: gpt-6.2-sol\n...API Error: 529 Overloaded...", served: ["gpt-6.2-sol"] });
		expect(codexTimeout).toMatchObject({ capacity: false, outcome: "timeout", served: null });
		const raw = JSON.stringify({ is_error: true, result: "API Error: 529 Overloaded", modelUsage: { "claude-fable-5-2": {} } });
		const fable = readOutput("claude", raw, "");
		expect(judge("claude", { ...fable, why: "empty review" })).toMatchObject({ capacity: true, outcome: "capacity", served: null });
		const sonnet = ["claude-sonnet-5", "claude-haiku-5-5"];
		expect(servedModel(sonnet, "sonnet")).toBe("claude-sonnet-5");
		expect(unexplained({ runner: "claude", requested: "sonnet", served: sonnet })).toBeUndefined();
	});
	it("judges each agy try by its own exit line", () => {
		const effort = (model: string) => model.split("-").at(-1) ?? "";
		const tries = (log: string[], verdict?: string, timer = false) => agyTries(`${log.map((l) => `agy-review: attempt ${l}`).join("\n")}\n`, effort, verdict, timer);
		// Carbon returned output that was not JSON (exit 4) after 300 s, then something cut Argon short.
		const cut = ["gemini-4-carbon-high started", "gemini-4-carbon-high exit 4 300s", "gemini-4-argon-high started"];
		expect(tries(cut, undefined, true).map((t) => [t.outcome, t.seconds])).toEqual([
			["error", 300],
			["timeout", undefined],
		]);
		expect(tries(cut, undefined, false)[1].outcome).toBe("error");
		// The operator stopped the round: Carbon keeps its error, and Argon counts as cancelled, not as the model's failure.
		expect(agyTries(`${cut.map((l) => `agy-review: attempt ${l}`).join("\n")}\n`, effort, undefined, false, true).map((t) => t.outcome)).toEqual([
			"error",
			"cancelled",
		]);
		const answered = ["gemini-4-hydrogen-xhigh started", "gemini-4-hydrogen-xhigh exit 0 120s"];
		expect(tries(answered, verdictOf("Review complete").verdict)[0].outcome).toBe("error");
		expect(tries(answered, verdictOf("VERDICT: PASS").verdict)[0]).toMatchObject({ outcome: "PASS", effort: "xhigh", seconds: 120 });
		// A stop that lands after a try exited 0 keeps the verdict agy-review already printed.
		expect(agyTries(`${answered.map((l) => `agy-review: attempt ${l}`).join("\n")}\n`, effort, "PASS", false, true)[0].outcome).toBe("PASS");
		// agy's own non-zero exit, which agy-review reports as 8, is an error, never a timeout or capacity stop.
		expect(tries(["gemini-4-argon-high started", "gemini-4-argon-high exit 8 4s"])[0].outcome).toBe("error");
		expect(tries(["gemini-4-argon-high started", "gemini-4-argon-high exit 7 9s"])[0].outcome).toBe("capacity");
	});
});

describe("precheck clean start", () => {
	it("starts only from a full, clean run whose skips are neutral or the unit fallback's files left to CI", () => {
		const full = { kind: "precheck", base: "b", tree: "t", start: 1, red: [], failed: [], unattributed: false, skipped: ["typecheck (workers) (CI skips this group)"] };
		expect(cleanStart(full)).toBe(true);
		expect(cleanStart({ ...full, skipped: ["unit tests (7824 of 8044 files left to CI (full plan: empty-selection))"] })).toBe(true);
		expect(cleanStart({ ...full, skipped: ["unit tests (40 of 900 files left to CI (time budget))"] })).toBe(true);
		for (const bad of [
			{ since: 0 },
			{ void: true },
			{ red: ["unit tests"] },
			{ unattributed: true },
			{ skipped: ["typecheck (workers) (stale install)"] },
			{ skipped: ["check:state-writes (time budget)"] },
			{ skipped: ["unit tests (left to CI (time budget, ran 700.1s))"] },
			{ kind: "gate" },
		])
			expect(cleanStart({ ...full, ...bad })).toBe(false);
	});
	it("chains an incremental start to a clean full run on its fork point, never past an outstanding failure", () => {
		const full = { kind: "precheck", base: "b", tree: "t1", start: 1, red: [], skipped: [] };
		const inc = { ...full, tree: "t2", start: 2, since: 1 };
		const latest = { ...full, tree: "t3", start: 3, since: 2 };
		// A fourth run started from run 1; the latest clean run, run 3, now qualifies too.
		expect(cleanStart(latest, [full, inc, latest])).toBe(true);
		expect(cleanStart({ ...latest, policy: "new" }, [full, { ...inc, policy: "old" }])).toBe(false);
		expect(cleanStart(inc, [inc])).toBe(false);
		expect(cleanStart(latest, [{ ...full, base: "moved" }, inc, latest])).toBe(false);
		expect(cleanStart(latest, [full, { ...inc, red: ["unit tests"] }, latest])).toBe(false);
		const owed = "unit tests (1 earlier-red files not rerun (held back as failing in another lane))";
		expect(cleanStart(latest, [full, { ...inc, skipped: [owed] }, latest])).toBe(false);
		expect(cleanStart(latest, [full, inc, { ...inc, tree: "t2b" }, latest])).toBe(false);
	});
	it("names an earlier red step that the last run skipped", () => {
		const red = { start: 1, red: ["unit tests"] };
		const left = ["typecheck (workspaces) (CI skips this group)", "unit tests (300 of 412 files left to CI (time budget))"];
		expect(skippedRed([red], left)).toEqual({ step: "unit tests", start: 1 });
		expect(skippedRed([red], ["unit tests (stale install)"])).toEqual({ step: "unit tests", start: 1 });
		// Only the last run rerunning the step clears it; a green run in between does not.
		expect(skippedRed([red], ["typecheck (workspaces) (CI skips this group)"])).toBeUndefined();
		expect(skippedRed([red, { start: 2, red: [] }], left)).toEqual({ step: "unit tests", start: 1 });
		expect(skippedRed([red, { start: 2, red: ["unit tests", "typecheck (workers)"] }], ["typecheck (workers) (stale install)"])).toEqual({ step: "typecheck (workers)", start: 2 });
		// A pre-existing step never reaches here: redOf clears it, so the run has nothing red.
		expect(skippedRed([{ start: 1, red: [] }], left)).toBeUndefined();
		expect(skippedRed([{ start: 1, red: ["typecheck (workers)"] }], ["typecheck (workspaces) (CI skips this group)"])).toBeUndefined();
	});
});

describe("closing a round by orchestrator", () => {
	// Gemini passed, Codex's one finding was a plan sentence, and one hunk (:32) changed since the round.
	const plan = "docs/plans/abc-123-plan-decision.md";
	const code = "Tools/gate.ts";
	const closeRefusals = (a: Omit<Parameters<typeof refusals>[0], "planDoc">) => refusals({ planDoc: planDocIn("docs/plans"), ...a });
	const seats = [
		{ seat: "gemini", verdict: "PASS" },
		{ seat: "codex", verdict: "FAIL", findings: ["BLOCKING — AC 3 requires every re-ask to target the model that produced the refused answer."], declared: 1 },
	];
	const entry = { finding: "codex 1", bound: true, criterion: true, corrected: [plan, 32] as [string, number], code: [code, true] as [string, boolean], why: "line 29 re-asks the seat" };
	const hunks: Record<string, [number, number][]> = { [plan]: [[32, 1]] };
	it("closes a docs-only wording fix behind one dissent, and sends everything else to review", () => {
		expect(closeRefusals({ seats, hunks, entries: [entry] })).toEqual([]);
		// A criterion outside the ticket plan's acceptance criteria, such as a Blast radius line.
		expect(closeRefusals({ seats, hunks, entries: [{ ...entry, bound: false }] })).toEqual([
			'codex 1: its criterion is not a line of the ticket plan\'s "## Acceptance criteria"',
		]);
		// The companion case: the edit changed the agreed criterion's own line.
		expect(closeRefusals({ seats, hunks, entries: [{ ...entry, criterion: false }] })).toEqual([
			"codex 1: its criterion no longer reads as decided; a changed requirement goes to review",
		]);
		// Both seats dissented, or code changed since the round.
		const both = [{ ...seats[1], seat: "gemini" }, seats[1]];
		expect(closeRefusals({ seats: both, hunks, entries: [entry] })).toContain("closing needs exactly one seat that answered FAIL and another that passed");
		expect(closeRefusals({ seats, hunks: { ...hunks, [code]: [[421, 4]] }, entries: [entry] })).toEqual([
			`${code} is not a plan file; send the change to review`,
			`${code}:421 changed and no entry cites it`,
		]);
		// A waived Gemini leaves no passing peer; a count the finding lines miss; an uncited hunk; SKILL.md is executable.
		expect(closeRefusals({ seats: [seats[1]], hunks, entries: [entry] })).toEqual(["closing needs exactly one seat that answered FAIL and another that passed"]);
		expect(closeRefusals({ seats: [seats[0], { ...seats[1], declared: 2 }], hunks, entries: [entry] })).toEqual([
			"codex's BLOCKING findings cannot all be read (1 lines, count 2)",
		]);
		// A pure deletion adds no line to cite; docs a script reads are program input; code must be a reviewed code line.
		expect(closeRefusals({ seats, hunks: { [plan]: [[32, 1], [40, 0]] }, entries: [entry] })).toEqual([`${plan}:40 changed and no entry cites it`]);
		const north = "docs/product/north-star.md";
		expect(closeRefusals({ seats, hunks: { [north]: [[5, 1]] }, entries: [{ ...entry, corrected: [north, 5] }] })).toEqual([`${north} is not a plan file; send the change to review`]);
		expect(closeRefusals({ seats, hunks, readers: { [plan]: ["scripts/evals/run-eval.ts"] }, entries: [entry] })).toEqual([
			`${plan} is read by scripts/evals/run-eval.ts; send the change to review`,
		]);
		expect(closeRefusals({ seats, hunks, entries: [{ ...entry, code: ["README.md", true] }] })).toEqual(["codex 1: README.md is not a reviewed line of code"]);
		const skill = "SKILL.md";
		expect(closeRefusals({ seats, hunks: { [skill]: [[10, 1]] }, entries: [{ ...entry, corrected: [skill, 10] }] })).toEqual([
			`${skill} is not a plan file; send the change to review`,
		]);
	});
});

describe("precheck slice order", () => {
	it("reads each failing file once from a CI job log, then orders the diff, CI failures, guard folders and the rest", () => {
		// Lines as a `test (4, 8)` job log prints them, colors included.
		const log = [
			"2026-11-23T02:41:39.1742345Z \x1b[41m\x1b[1m FAIL \x1b[22m\x1b[49m \x1b[30m\x1b[46m isolated \x1b[49m\x1b[39m src/packages/tools/__tests__/coverage.test.ts\x1b[2m > \x1b[22mA0 second inventory",
			"2026-11-23T02:41:39.1745000Z \x1b[41m\x1b[1m FAIL \x1b[22m\x1b[49m scripts/__tests__/writers.test.ts\x1b[2m > \x1b[22mD6",
			"2026-11-23T02:41:39.1746000Z \x1b[41m\x1b[1m FAIL \x1b[22m\x1b[49m \x1b[30m\x1b[46m isolated \x1b[49m\x1b[39m src/packages/tools/__tests__/coverage.test.ts\x1b[2m > \x1b[22mA1",
			"2026-11-23T02:41:39.1747000Z  \x1b[32m✓\x1b[39m src/workers/src/a.test.ts",
			// Every test root vitest includes counts, brackets in a route path too.
			"2026-11-23T02:41:39.1748000Z \x1b[41m\x1b[1m FAIL \x1b[22m\x1b[49m .github/scripts/poll.test.ts\x1b[2m > \x1b[22mpolls",
			"2026-11-23T02:41:39.1749000Z \x1b[41m\x1b[1m FAIL \x1b[22m\x1b[49m docs/reference/cleanup-flags.test.ts\x1b[2m > \x1b[22mflags",
			"2026-11-23T02:41:39.1750000Z \x1b[41m\x1b[1m FAIL \x1b[22m\x1b[49m src/apps/web/app/api/documents/[id]/url/__tests__/route.test.ts\x1b[2m > \x1b[22mGET",
		].join("\n");
		expect(failingFiles(log)).toEqual([
			"src/packages/tools/__tests__/coverage.test.ts",
			"scripts/__tests__/writers.test.ts",
			".github/scripts/poll.test.ts",
			"docs/reference/cleanup-flags.test.ts",
			"src/apps/web/app/api/documents/[id]/url/__tests__/route.test.ts",
		]);
		const plan = [
			"src/z.test.ts",
			"scripts/__tests__/guard.test.ts",
			"src/once.test.ts",
			"src/often.test.ts",
			"src/diff.test.ts",
			"src/y.test.ts",
			"src/noisy.test.ts",
			"src/noisy-red.test.ts",
			"src/noisy-diff.test.ts",
			"src/sometimes.test.ts",
		];
		const fails = new Map([
			["src/once.test.ts", 1],
			["src/often.test.ts", 9],
			["src/sometimes.test.ts", 2],
			["src/noisy.test.ts", 20],
		]);
		const inputs = {
			earlier: ["src/red-unplanned.test.ts", "src/noisy-red.test.ts", "src/noisy-diff.test.ts"],
			changed: new Set(["src/diff.test.ts", "src/noisy-diff.test.ts"]),
			fails,
			last: new Set(["src/noisy.test.ts", "src/noisy-red.test.ts", "src/noisy-diff.test.ts"]),
		};
		const first = matcher(["scripts/__tests__/**"]);
		const order = riskOrder(plan, { ...inputs, fits: true, first });
		// A plan that does not fit keeps groups 1-4 only.
		expect(riskOrder(plan, { ...inputs, fits: false, first })).toEqual(order.slice(0, 6));
		expect(order).toEqual([
			"src/red-unplanned.test.ts", // 1: red earlier, kept though unplanned
			"src/noisy-diff.test.ts", // 1: red earlier and noisy elsewhere, but in this change
			"src/diff.test.ts", // 2: this change
			"src/often.test.ts", // 3: two or more CI runs, most first
			"src/sometimes.test.ts",
			"scripts/__tests__/guard.test.ts", // 4: precheck.tests.first
			"src/z.test.ts", // 5: the rest, a single CI run included
			"src/once.test.ts",
			"src/y.test.ts",
			"src/noisy-red.test.ts", // 6: another worktree saw it fail, which outranks red earlier
			"src/noisy.test.ts",
		]);
	});
});

describe("receipts from before the roster settings", () => {
	it("charges a failure to its request, keeps capacity to Claude, and names one answering model", () => {
		const round = (seats: object[]) => [{ kind: "gate", seats }];
		const at = { start: 0, end: 1_800_000 };
		// A Codex timeout whose transcript quoted the 529 text, so the old gate stored capacity: true.
		const astra = { seat: "astra", attempts: [{ ...at, model: "gpt-6.2-astra medium", why: "hit its 30-minute ceiling", capacity: true }] };
		// A failed Fable attempt whose only usage was a helper model.
		const fable = { seat: "fable", attempts: [{ ...at, model: "claude-haiku-5-5 medium", why: "exit 1", capacity: false }] };
		expect(seatEntries(round([astra, fable]))).toEqual([
			{ model: "gpt-6.2-astra", effort: "medium", outcome: "timeout", seconds: 1800 },
			{ model: "fable", effort: "medium", outcome: "error", seconds: 1800 },
		]);
		expect(reviewerName({ seat: "fable", model: "claude-haiku-5-5+claude-fable-5-2 medium" })).toBe("claude-fable-5-2 medium");
		// An old Fable seat whose Opus fallback answered.
		const fallback = { seat: "fable", model: "claude-haiku-5-5+claude-opus-5-5 medium", attempts: [{ seat: "fable" }, { seat: "opus" }] };
		expect(reviewerName(fallback)).toBe("claude-opus-5-5 medium");
		// The old gate parsed try lines out of every runner's stderr; a Codex transcript that quoted some keeps its timeout.
		const quoted = { ...astra.attempts[0], tries: [{ model: "x", exit: 7, seconds: 4 }] };
		expect(seatEntries(round([{ seat: "astra", attempts: [quoted] }]))).toEqual([{ model: "gpt-6.2-astra", effort: "medium", outcome: "timeout", seconds: 1800 }]);
	});
});

describe("Seats record line", () => {
	it("keeps every attempt and takes medians across attempts with a known duration", () => {
		const line = formatSeats([
			{ model: "gpt-6.2-sol", effort: "high", outcome: "PASS", seconds: 100 },
			{ model: "gemini-4-carbon-high", effort: "high", outcome: "error", seconds: 300 },
			{ model: "gemini-4-argon-high", effort: "high", outcome: "timeout" },
			{ model: "gpt-6.2-sol", effort: "high", outcome: "FAIL", seconds: 300 },
		]);
		expect(line).toBe("gpt-6.2-sol high PASS 100s, FAIL 300s; gemini-4-carbon-high high error 300s; gemini-4-argon-high high timeout ?s");
		const { rows, unparsed } = summarize([line, "gpt-6.2-sol high PASS 200s, cancelled 40s", undefined]);
		expect(unparsed).toBe(1);
		expect(rows.find((r) => r.model === "gpt-6.2-sol")).toMatchObject({ prs: 2, attempts: 4, median: 150, answeredMedian: 200, outcomes: { cancelled: 1 } });
		expect(rows.find((r) => r.model === "gemini-4-argon-high")).toMatchObject({ attempts: 1, median: Number.NaN, outcomes: { timeout: 1 } });
	});
});

describe("fixes after the review", () => {
	it("allows only the settings' test files, and generated files by their own patterns", () => {
		expect(["src/apps/web/e2e/flow.spec.ts", "a.test.ts", "src/x/a.test.ts", "src/x/__snapshots__/a.snap"].every(testOnly)).toBe(true);
		expect(testOnly("src/x/__tests__/helper.ts")).toBe(false);
		const generated = matcher(["skills/manifest.json", "gen/**/*.pb.go"]);
		expect(["skills/manifest.json", "gen/api/v1/x.pb.go"].every(generated)).toBe(true);
		expect(["skills/other/manifest.json", "gen/api/v1/x.go"].some(generated)).toBe(false);
	});
});

describe("plan decision", () => {
	const answer = (scores: string, blocking: number, verdict: string, findings = "") =>
		planCard(`${findings}SCORES: ${scores}\nBLOCKING: ${blocking}  \nVERDICT: ${verdict}`, verdict, 38);
	const at = (c: number, b: number, d: number, p: number) => `Correctness ${c}, Blast radius ${b}, Delivery effort and reuse ${d}, Proof of outcome ${p}`;
	it("reads the injected axes and refuses another scale, a count its findings contradict, or a verdict its scores contradict", () => {
		expect(planCard(`**SCORES: ${at(10, 10, 9, 9)}**\nBLOCKING: 0\nVERDICT: PASS`, "PASS", 38)).toEqual({ scores: [10, 10, 9, 9], total: 38, blocking: 0 });
		// The bar is the plan.bar setting.
		expect(planCard(`SCORES: ${at(9, 9, 9, 9)}\nBLOCKING: 0\nVERDICT: PASS`, "PASS", 36)).toMatchObject({ total: 36 });
		// A seat may open a finding with "BLOCKING:"; only the digits-only line is the count.
		expect(answer(at(9, 9, 9, 9), 1, "FAIL", "BLOCKING: Group 1 (`wasRed`) is prepended ahead of `riskOrder`'s output\n")).toMatchObject({ total: 36, blocking: 1 });
		// A seat that scored on axes and a scale of its own.
		expect(answer("Correctness 95, completeness 95, feasibility 95, verification 80", 1, "FAIL", "BLOCKING — P3\n")).toHaveProperty("error");
		// A pass at 10/9/9/9 is under the bar.
		expect(answer(at(10, 9, 9, 9), 0, "PASS")).toEqual({ error: "VERDICT: PASS at 37/40, under 38" });
		expect(answer(at(10, 10, 10, 10), 0, "PASS", "BLOCKING — the write path links an unresolved person\n")).toEqual({ error: "BLOCKING: 0 with 1 BLOCKING findings" });
		expect(answer(at(10, 10, 10, 10), 0, "FAIL")).toEqual({ error: "VERDICT: FAIL with BLOCKING: 0" });
		expect(planCard("BLOCKING: 0\nVERDICT: PASS", "PASS", 38)).toEqual({ error: "0 SCORES lines, need one" });
	});
	it("keeps a Could not verify list written inline, under a numbered or bare heading, and drops none", () => {
		// A form an uppercase-heading parser would record as null.
		expect(unverifiedOf("x\nCould not verify (read-only review): live execution of Vitest, `tsc`\nBLOCKING: 1")).toBe("live execution of Vitest, `tsc`");
		expect(unverifiedOf("COULD NOT VERIFY:\n\n- a\n- b\n\nBLOCKING [x.ts:1] finding\nBLOCKING: 1\nVERDICT: FAIL")).toBe("- a\n- b");
		expect(unverifiedOf("## 3. Could not verify:\n- a\nSCORES: x")).toBe("- a");
		expect(unverifiedOf("NOTE: the seat could not verify: x\n**Could not verify:**\n\n- none\n\nBLOCKING: 0")).toBeUndefined();
	});
	it("passes a plan only on every expected seat at the bar, and binds the Plan line to the latest plan round", () => {
		const codex = { runner: "codex", requested: "gpt-6.2-sol", effort: "high", served: ["gpt-6.2-sol"], servedEffort: "high" };
		const seat = (name: string, verdict: string | undefined, card?: object, a: object = codex) => ({ seat: name, verdict, card, attempts: [a] });
		const gemini = seat("gemini", "PASS", { total: 38, blocking: 0 }, { runner: "agy" });
		expect(planGaps([gemini, seat("codex", "PASS", { total: 39, blocking: 0 })], ["gemini", "codex"], 38)).toEqual([]);
		// 9/9/9/9 with a finding.
		expect(planGaps([seat("gemini", "FAIL", { total: 36, blocking: 1 }), seat("codex", "PASS", { total: 39, blocking: 0 })], ["gemini", "codex"], 38)).toEqual(["gemini: 36/40, 1 blocking"]);
		expect(planGaps([seat("codex", "PASS", { total: 40, blocking: 0 })], ["gemini", "codex"], 38)).toEqual(["gemini: not seated"]);
		expect(planGaps([gemini, seat("claude", undefined), seat("codex", "PASS")], ["gemini", "claude"], 38)).toEqual(["claude: no answer"]);
		expect(planGaps([gemini, seat("codex", "PASS", { total: 39, blocking: 0 }, { ...codex, served: ["gpt-6-luna"] })], ["gemini", "codex"], 38)).toEqual([
			"codex: asked for gpt-6.2-sol and was served gpt-6-luna",
		]);
		const pass = { run: 2, outcome: "pass", limits: "test runs only", seats: [{ seat: "gemini", total: 38 }, { seat: "codex", total: 39 }] };
		expect(planLine(pass, 2)).toBe("Plan: pass run 2 (gemini 38/40, codex 39/40); limits checked: test runs only");
		expect(planLine(pass, 3)).toBe("Plan: none for plan run 3");
		expect(planLine(undefined, undefined)).toBe("Plan: none");
		const split = { outcome: "split", from: "ABC-1-first", fromRun: 4, fromOutcome: "pass", plan: "docs/plans/abc-1-x.md" };
		expect(planLine(split, undefined)).toBe("Plan: split from ABC-1-first plan run 4 (pass), plan docs/plans/abc-1-x.md");
		expect(planLine(split, 1)).toBe("Plan: none for plan run 1");
		const plan = (criterion: string, files: string) => ["# Plan", "## Acceptance criteria", "Each kept.", criterion, "", "## Files to touch", files];
		expect(criteriaOf(plan("1. A holds.", "- b.ts"))).toBe(criteriaOf(plan("1. A holds.", "- b.ts\n- c.ts")));
		expect(criteriaOf(plan("1. A holds.", "- b.ts"))).not.toBe(criteriaOf(plan("1. A mostly holds.", "- b.ts")));
		expect(criteriaOf(["# Plan", "## Goals", "- x"])).toBeUndefined();
		expect(criteriaOf(["## Acceptance criteria", "", "## Files to touch"])).toBeUndefined();
		const words = "Fix lines, implement (Recommended)";
		expect(planLine({ run: 6, outcome: "override", words, open: ["gemini: no scorecard", "codex: no scorecard"] }, 6)).toBe(
			`Plan: override of run 6 on "${words}"; open: gemini: no scorecard; codex: no scorecard`,
		);
	});
});

describe("delta review input", () => {
	it("binds a criterion to the plan's acceptance criteria, heading excluded, up to the next section or the end", () => {
		const plan = ["# P", "## Goals", "x", "## Acceptance criteria", "", "1. A seat is re-asked once.", "## Blast radius", "y"];
		expect(acceptanceLine(plan, 6)).toBe(true);
		expect([4, 5, 8].map((n) => acceptanceLine(plan, n))).toEqual([false, false, false]);
		expect(acceptanceLine(["## Acceptance criteria", "1. the last section"], 2)).toBe(true);
		expect(acceptanceLine(["## Goals", "1. x"], 2)).toBe(false);
	});
	it("names each hunk's enclosing declaration and changed top-level declarations, never an indented local", () => {
		// The shape of a correction to one exported function.
		const diff = [
			"--- a/trigger.ts",
			"+++ b/trigger.ts",
			"@@ -10,3 +10,4 @@ export async function runScheduledTick(",
			"+\tconst swept = 1;",
			"-export const LIMIT = 3;",
			"+export function summarize(x) {",
			"@@ -40 +41 @@ class Sweep {",
		].join("\n");
		expect(changedNames(diff)).toEqual(["runScheduledTick", "LIMIT", "summarize", "Sweep"]);
	});
	it("lists non-test files before tests by path, keeping git grep's order within each", () => {
		const hits = [
			"src/a/__tests__/t.test.ts:173:\t\tconst tick = await runScheduledTick(all);",
			"src/a/trigger.ts:847:export async function runScheduledTick(deps: ScheduleDeps) {",
			// A production line that mentions an e2e path is not a test.
			'src/b.ts:2:if (runScheduledTick("src/apps/web/e2e/x")) {}',
			"src/a/trigger.ts:1000:\t\t\tconst tick = await runScheduledTick(scheduleDeps());",
		];
		expect(orderHits(hits, testOnly).map((h) => h.split(":").slice(0, 2).join(":"))).toEqual([
			"src/a/trigger.ts:847",
			"src/b.ts:2",
			"src/a/trigger.ts:1000",
			"src/a/__tests__/t.test.ts:173",
		]);
	});
	it("bounds a delta's diff by lines, by line length and by total size", () => {
		const lines = ["@@ -1 +1 @@", `-${"x".repeat(5000)}`, `+${"y".repeat(5000)}`, " context", " more"];
		const cut = clipDiff(lines, 4, 100, 10_000);
		expect(cut.lines).toHaveLength(4);
		expect(cut.lines[1]).toBe(`-${"x".repeat(99)} … 4901 more characters`);
		expect(cut).toMatchObject({ more: 1, clipped: 2 });
		// The size budget stops before the line that would pass it.
		expect(clipDiff(lines, 400, 100, 150)).toEqual({ lines: [lines[0], cut.lines[1]], more: 3, clipped: 1 });
		expect(clipDiff([" a", " b"], 400, 1000, 64_000)).toEqual({ lines: [" a", " b"], more: 0, clipped: 0 });
	});
	it("keeps each BLOCKING finding whole, across a blank line, up to the next finding or footer", () => {
		const review = [
			"BLOCKING [Rule: every money value is denominated.] Criterion: AC5.",
			"- `stageFields` (enforce.ts:436): **BREAKS**",
			"- `settleFieldsUpdate` (enforce.ts:724): holds",
			"",
			"BLOCKING **Every qualified field carries its write.** Writer 4 admits companions.",
			"",
			"- **Breaks — `introSource`.** The fixture binds Alice.",
			"",
			"NOTE a neighbour holds.",
			"- not part of a finding",
			"Could not verify: none",
			"SCORES: Correctness 7, Blast radius 9, Delivery effort and reuse 10, Proof of outcome 10",
			"BLOCKING: 2",
			"VERDICT: FAIL",
		].join("\n");
		expect(blockingFindings(review)).toEqual([
			"BLOCKING [Rule: every money value is denominated.] Criterion: AC5.\n- `stageFields` (enforce.ts:436): **BREAKS**\n- `settleFieldsUpdate` (enforce.ts:724): holds",
			"BLOCKING **Every qualified field carries its write.** Writer 4 admits companions.\n\n- **Breaks — `introSource`.** The fixture binds Alice.",
		]);
		expect(blockingFindings("BLOCKING one line\n\nBLOCKING: 1\nVERDICT: FAIL")).toEqual(["BLOCKING one line"]);
	});
});

describe("rule 7 after a failed delta round", () => {
	const seats = (g?: string, c = "FAIL") => [{ seat: "gemini", verdict: g }, { seat: "codex", verdict: c }];
	const delta = { from: 1 };
	it("needs a decision for the latest counted diff round when it is a failed delta round", () => {
		const rows: any[] = [
			{ kind: "gate", stage: "diff", run: 1, seats: seats("FAIL") },
			{ kind: "gate", stage: "diff", run: 3, delta, seats: seats("FAIL") },
			{ kind: "gate", stage: "plan", run: 4, delta, seats: seats("FAIL") },
			{ kind: "gate", stage: "diff", run: 4, delta, cancelled: true, seats: seats() },
			{ kind: "gate", stage: "diff", run: 5, delta, seats: seats() },
			{ kind: "gate", stage: "diff", run: 6, delta, void: true, seats: seats("PASS", "PASS") },
		];
		expect(pendingRule7(rows)).toEqual({ run: 3, seats: ["gemini", "codex"] });
		expect(pendingRule7(rows.slice(0, 1))).toBeUndefined();
	});
	it("needs none once the orchestrator closed that round, or after a passing round", () => {
		const failed = { kind: "gate", stage: "diff", run: 3, delta, seats: seats("PASS") };
		expect(pendingRule7([failed])).toEqual({ run: 3, seats: ["codex"] });
		expect(pendingRule7([failed, { kind: "close", stage: "diff", run: 3 }])).toBeUndefined();
		expect(pendingRule7([failed, { kind: "gate", stage: "diff", run: 4, delta, seats: seats("PASS", "PASS") }])).toBeUndefined();
	});
});

describe("the round cap", () => {
	const round = (run: number, g: string, c: string) => ({ kind: "gate", stage: "diff", run, seats: [{ seat: "gemini", verdict: g }, { seat: "codex", verdict: c }] });
	const expected = () => ["gemini", "codex"];
	it("only delegates the latest complete review under its current plan", () => {
		const plan = { kind: "decision", stage: "plan", start: 5 };
		const failed = [1, 2].map((run) => ({
			kind: "gate", stage: "diff", run, decision: 5, author: "claude",
			seats: [
				{ seat: "gemini", verdict: "PASS", attempts: [{ runner: "agy", requested: "gemini" }] },
				{ seat: "codex", verdict: "FAIL", attempts: [{ runner: "codex", requested: "gpt", served: ["gpt"], effort: "high", servedEffort: "high" }] },
			],
		}));
		const rows = [plan, ...failed];
		expect(capSource(rows, "diff", expected)?.run).toBe(2);
		// A round that did not complete but already showed a FAIL is a failed round, and only the owner decides after it.
		expect(capRuns([...rows, { ...failed[1], run: 3, void: true }], "diff")).toEqual([2, 3]);
		expect(capSource([...rows, { ...failed[1], run: 3, void: true }], "diff", expected)).toBeUndefined();
		expect(capSource([...rows, { ...failed[1], run: 3, seats: [failed[1]!.seats[0], { ...failed[1]!.seats[1], verdict: undefined }] }], "diff", expected)?.run).toBe(2);
		expect(countedRounds([...rows, { ...failed[1], run: 3, void: true }], "diff").map((r) => r.run)).toEqual([1, 2]);
		expect(capSource([...rows, { ...plan, start: 6 }], "diff", expected)).toBeUndefined();
		expect(capSource([...rows, { kind: "close", stage: "diff", run: 2 }], "diff", expected)).toBeUndefined();
		expect(capSource([plan, failed[0], { ...failed[1], seats: [failed[1]!.seats[1]] }], "diff", expected)).toBeUndefined();
		expect(capSource([plan, { ...failed[0], seats: [failed[0]!.seats[1]] }, failed[1]], "diff", expected)).toBeUndefined();
		const planRound = (run: number) => ({ ...failed[0], stage: "plan", run, decision: undefined, seats: failed[0]!.seats.map((s) => ({ ...s, card: { total: 30, blocking: 1 } })) });
		expect(capSource([planRound(1), planRound(2)], "plan", expected)?.run).toBe(2);
		expect(capSource([planRound(1), { kind: "decision", stage: "plan", run: 1, outcome: "override", start: 9 }, planRound(2)], "plan", expected)).toBeUndefined();
	});
	it("selects Jev by default and takes the owner, another service or a command, and where and when each decides", () => {
		expect(loadSettings(defaults).decision.by).toBe("jev-1.13.0");
		for (const by of ["owner", "gpt-6-luna", { command: ["decide"] }]) expect(loadSettings(defaults, { decision: { by } }).decision.by).toEqual(by);
		expect(() => loadSettings(defaults, { decision: { by: "typo" } })).toThrow(/decision\.by/);
		expect(loadSettings(defaults, { decision: { after: { plan: 3, diff: 2 }, stages: ["diff"] } }).decision.after).toEqual({ plan: 3, diff: 2 });
		expect(() => loadSettings(defaults, { decision: { after: 6 } })).toThrow(/decision\.ceiling/);
	});
	it("counts a round stopped at its first FAIL, so stopping it buys no fresh try", () => {
		const stopped = { kind: "gate", stage: "diff", run: 2, cancelled: true, seats: [{ seat: "codex", attempts: [{ verdict: "FAIL" }] }, { seat: "gemini", attempts: [{ outcome: "cancelled" }] }] };
		expect(capRuns([round(1, "PASS", "FAIL"), stopped], "diff")).toEqual([1, 2]);
		// A round stopped before any verdict, or whose only answer was refused for its form, says nothing either way.
		const silent = { ...stopped, seats: [{ seat: "codex", attempts: [{ verdict: "FAIL", why: "answer: 2 BLOCKING count lines, need one" }] }] };
		expect(capRuns([round(1, "PASS", "FAIL"), silent], "diff")).toBeUndefined();
	});
	it("refuses a diff answer whose count, findings and verdict disagree, and reads a pull request's checks", () => {
		expect(countCheck("Could not verify: none\nBLOCKING: 0\nVERDICT: PASS", "PASS")).toBeUndefined();
		expect(countCheck("BLOCKING: the id is dropped, a.ts:1\nBLOCKING: 1\nVERDICT: FAIL", "FAIL")).toBeUndefined();
		expect(countCheck("BLOCKING: the id is dropped, a.ts:1\nBLOCKING: 1\nVERDICT: PASS", "PASS")).toBe("VERDICT: PASS with BLOCKING: 1");
		expect(countCheck("BLOCKING: the id is dropped, a.ts:1\nBLOCKING: 0\nVERDICT: PASS", "PASS")).toBe("BLOCKING: 0 with 1 BLOCKING findings");
		expect(countCheck("VERDICT: PASS", "PASS")).toBe("0 BLOCKING count lines, need one");
		const check = (name: string, bucket: string) => ({ name, bucket });
		expect(checksVerdict([check("test", "pass"), check("docs", "skipping")])).toBeUndefined();
		expect(checksVerdict([])).toBeUndefined();
		expect(checksVerdict([check("test", "pass"), check("lint", "fail"), check("build", "pending")])).toBe("failed: lint");
		expect(checksVerdict([check("test", "pass"), check("build", "pending")])).toBe("still running: build");
		expect(checksVerdict([check("deploy", "cancel")])).toBe("failed: deploy");
	});
	it("caps after as many failed rounds in a row as the settings say", () => {
		const rows: any[] = [round(1, "FAIL", "PASS"), round(2, "FAIL", "FAIL"), round(3, "PASS", "FAIL")];
		expect(capRuns(rows, "diff", 3)).toEqual([1, 2, 3]);
		expect(capRuns(rows.slice(1), "diff", 3)).toBeUndefined();
		expect(capRuns(rows, "diff", 1)).toEqual([3]);
	});
	it("carries only plan refinements and requires every finding to be represented", () => {
		const finding = { kind: "existing-query", issue: "Count includes other jobs", evidence: "Rows already record the job", next: "Filter by job" };
		const packet = { promise: "Each job completes", previous: "Added the completion query", findings: { "codex 1": finding } };
		const actions = (stage: Stage, unknown = false) => capOptions(packet, packet.findings, packet.promise, stage, unknown);
		expect(actions("plan")).toHaveProperty("implement");
		expect(actions("diff")).not.toHaveProperty("implement");
		expect(actions("plan", true)).not.toHaveProperty("implement");
		expect(() => capOptions(packet, { ...packet.findings, "gemini 1": finding }, packet.promise, "plan", false)).toThrow(/Account for exactly/);
		expect(() => capOptions(packet, { "codex 1": { ...finding, issue: "The code never saves the outcome" } }, packet.promise, "plan", false)).toThrow(/reviewed text/);
		expect(() => capOptions(packet, packet.findings, "Both types must complete", "plan", false)).toThrow(/reviewed text/);
		finding.kind = "repair";
		expect(actions("plan")).not.toHaveProperty("implement");
		finding.kind = "diff-proof";
		expect(actions("plan")).toHaveProperty("implement");
		expect(actions("diff")).not.toHaveProperty("implement");
		finding.kind = "owner";
		expect(Object.keys(actions("diff"))).toEqual(["owner"]);
	});
	it("separates an answered repair from operating permission and starts a fresh sequence after a plan decision", () => {
		const ask = { event: "asked", reason: "repair", start: 10 };
		const answer = { event: "answered", start: 11 };
		expect(answeredRepair([ask, answer], 9)).toBe(true);
		for (const reason of ["permission", "scope", "other"])
			expect(answeredRepair([{ ...ask, reason }, answer], 9)).toBe(false);
		expect(answeredRepair([ask, answer], 12)).toBe(false);
		expect(answeredRepair([answer, ask], 9)).toBe(false);
		expect(answeredRepair([ask, answer, ask], 9)).toBe(false);
		for (const stage of ["plan", "diff"]) {
			const fail = (run: number) => ({ kind: "gate", stage, run, seats: [{ verdict: "FAIL" }] });
			const rows = [fail(1), fail(2), { kind: "decision" }];
			expect(capRuns([...rows, fail(3)], stage)).toBeUndefined();
			expect(capRuns([...rows, fail(3), fail(4)], stage)).toEqual([3, 4]);
		}
	});
	it("requires the repair to fix the decision named by the independent reviewer", () => {
		const declared = { at: "writer decision", input: "no policy row", before: "commits early", expected: "waits" };
		const line = "Repair case: " + JSON.stringify(declared);
		const issue = "BLOCKING: the writer commits too early";
		const original = { input: declared.input, before: declared.before, expected: declared.expected, observed: "waits" };
		const checks = { reference: "local trace", at: declared.at, original, neighbor: { input: "existing row", expected: "commits", observed: "commits" } };
		const finding = { issue: issue + "\n" + line, checks, kind: "repair", evidence: "writer trace", next: "wait for policy" };
		const findings = { first: finding };
		const packet = { promise: "safe write", previous: "guard added", findings };
		for (const stage of ["plan", "diff"] as const) {
			const actions = () => capOptions(packet, findings, packet.promise, stage, false);
			const proof = () => ownerRepairProof({ run: 2, findings }, 2, findings);
			expect(actions()).toHaveProperty("review");
			expect(proof()).toBe(findings);
			finding.checks = { ...checks, at: "plan wording", original: { input: "Approach section", before: "absent", expected: "present", observed: "present" } };
			expect(actions()).not.toHaveProperty("review");
			expect(proof).toThrow();
			finding.checks = checks;
			for (const invalid of [issue + " quotes " + JSON.stringify(declared), line + "\n" + line, issue + " quotes " + line + "\n```text\n" + line + "\n```", "Repair case: {}"]) {
				finding.issue = invalid;
				expect(actions()).not.toHaveProperty("review");
				expect(proof).toThrow();
			}
			finding.issue = issue + "\n" + line;
		}
	});
	it("withholds every review purchase with a broken neighbor while keeping a settled plan handoff", () => {
		const original = { before: "two", input: "original", expected: "three", observed: "three" };
		const neighbor = { input: "neighbor", expected: "zero", observed: "three" };
		const checks = { at: "count", reference: "local probe", original, neighbor };
		const repair = { kind: "repair", issue: 'required\nRepair case: {"at":"count","input":"original","before":"two","expected":"three"}', evidence: "local", next: "fix", checks, smallerChecks: checks };
		const optional = { kind: "optional", issue: "optional", evidence: "local", next: "defer" };
		const packet = { promise: "count each row", previous: "wrong count", smallerFix: "reuse counter", findings: { a: repair, b: optional } };
		const options = () => Object.keys(capOptions(packet, packet.findings, packet.promise, "diff", false));
		expect(options()).toEqual(["owner"]);
		const ownerProof = () => ownerRepairProof({ run: 2, findings: packet.findings }, 2, packet.findings);
		expect(ownerProof).toThrow(/a neighbor: expected "zero", observed "three"/);
		expect(() => ownerRepairProof({ run: 1, findings: packet.findings }, 2, packet.findings)).toThrow(/latest/);
		neighbor.observed = "zero";
		expect(ownerProof()).toBe(packet.findings);
		expect(options()).toEqual(["review", "narrow", "followup", "owner"]);
		repair.smallerChecks = { ...checks, neighbor: { ...neighbor, input: "different" } };
		expect(options()).toEqual(["review", "followup", "owner"]);
		repair.kind = "private";
		expect(options()).toEqual(["owner"]);
	});
	it("uses both option orders on each provider and sends disagreement to the owner", async () => {
		for (const model of ["jev-1.13.0", "gpt-6-luna"] as const) {
			const options = { review: "Review the repair", owner: "Ask the owner" };
			const send = async (_url: unknown, init?: RequestInit) => {
				const data = JSON.parse(String(init?.body));
				const openai = model === "gpt-6-luna";
				const safeState = {
					stage: "diff", reviewsLeft: 2, previousDecision: "none", originalAndNeighborPassed: true,
					findings: { repair: 1, "diff-proof": 0, test: 0, fixture: 0, "existing-query": 0, optional: 0, owner: 0, private: 0 }
				};
				expect(data).toEqual(openai ? { model, input: [{ role: "user", content: [{ type: "input_json", data: safeState }] }], questions: expect.any(Array) } :
					{ model, state: safeState, questions: expect.any(Object) });
				const order = openai ? data.questions.map((q: any) => q.choices.map((c: any) => c.value)) :
					Object.values(data.questions).map((q: any) => Object.keys(q.criteria));
				expect(order).toEqual([["review", "owner"], ["owner", "review"]]);
				const answers = ["review", "owner"].map((choice, i) => {
					const probabilities = { review: i ? 0.01 : 0.99, owner: i ? 0.99 : 0.01 };
					return { name: i ? "route_reverse" : "route_forward", type: "choice", choice, probabilities: openai ?
						Object.entries(probabilities).map(([value, probability]) => ({ value, probability })) : probabilities };
				});
				return Response.json({ model, answers: openai ? answers : Object.fromEntries(answers.map((a) => [a.name, a])) });
			};
			const marker = "fictional-local-only";
			const original = { before: "wrong", input: marker, expected: marker, observed: marker };
			const checks = { at: marker, reference: marker, original, neighbor: { ...original, input: marker + " neighbor" } };
			const finding = { kind: "repair", issue: "Repair case: " + JSON.stringify({ at: marker, input: marker, before: "wrong", expected: marker }), evidence: marker, next: marker, checks, smallerChecks: checks };
			const local = { stage: "diff" as const, reviewsLeft: 2, previousDecision: marker, findings: { [marker]: finding }, promise: marker, previous: marker, smallerFix: marker };
			const result = await chooseAtCap(model, "test", local, { ...options, review: marker }, THRESHOLDS, send);
			expect(result.action).toBe("owner");
			expect(result.pick).toHaveProperty("reason", "disagreement");
			finding.kind = "private";
			let calls = 0;
			await expect(chooseAtCap(model, "test", local, options, THRESHOLDS, async () => { calls++; return new Response(); })).rejects.toThrow(/local owner/);
			expect(calls).toBe(0);

		}
	});
	it("reports no repair check for a settled plan handoff on either provider", async () => {
		const item = { kind: "existing-query", issue: "filter by job", evidence: "job recorded", next: "read the settled result" };
		for (const model of ["jev-1.13.0", "gpt-6-luna"] as const) {
			let sent: any;
			const send = async (_url: string, init: RequestInit) => {
				const body = JSON.parse(String(init.body));
				sent = body.state ?? body.input[0].content[0].data;
				return new Response("", { status: 503 });
			};
			await expect(chooseAtCap(model, "test", { stage: "plan", reviewsLeft: 2, findings: { a: item } }, { implement: "", owner: "" }, THRESHOLDS, send)).rejects.toThrow(/503/);
			expect(sent).not.toHaveProperty("originalAndNeighborPassed");
		}
	});
	it("reads an OpenAI Decisions reply with no model field, matching answers by name", async () => {
		const options = { review: "Review the repair", owner: "Ask the owner" };
		const answer = (name: string) => ({ name, type: "choice", choice: "review", probabilities: [{ value: "review", probability: 0.9 }, { value: "owner", probability: 0.1 }] });
		const send = async () => Response.json({ answers: [answer("route_forward"), answer("route_reverse")], usage: { input_tokens: 10 } });
		expect((await chooseAtCap("gpt-6-luna", "test", { stage: "plan", reviewsLeft: 6, findings: {} }, options, THRESHOLDS, send)).action).toBe("review");
	});
	it("can spend one review at the existing choice floor but requires stronger evidence to start coding", async () => {
		for (const choice of ["review", "implement"] as const) {
			const options = { [choice]: "Next step", owner: "Ask the owner" };
			const answer = { type: "choice", choice, probabilities: { [choice]: 0.8, owner: 0.2 } };
			const send = async () => Response.json({ model: "jev-1.13.0", answers: { route_forward: answer, route_reverse: answer } });
			expect((await chooseAtCap("jev-1.13.0", "test", { stage: "plan", reviewsLeft: 6, findings: {} }, options, THRESHOLDS, send)).action).toBe(choice === "review" ? "review" : "owner");
			// The floors are settings: a lower one for implementing lets the same evidence through.
			expect((await chooseAtCap("jev-1.13.0", "test", { stage: "plan", reviewsLeft: 6, findings: {} }, options, { ...THRESHOLDS, acceptImplement: 0.7 }, send)).action).toBe(choice);
		}
	});
	it("caps after two failing rounds in a row, counted from the stage's last orchestrator closure", () => {
		const rows: any[] = [round(2, "FAIL", "FAIL"), round(3, "PASS", "FAIL")];
		expect(capRuns(rows, "diff")).toEqual([2, 3]);
		expect(capRuns(rows, "plan")).toBeUndefined();
		const closed = [...rows, { kind: "close", stage: "diff", run: 3 }];
		expect(capRuns(closed, "diff")).toBeUndefined();
		expect(capRuns([...closed, round(4, "PASS", "FAIL")], "diff")).toBeUndefined();
		expect(capRuns([...closed, round(4, "PASS", "FAIL"), round(5, "FAIL", "PASS")], "diff")).toEqual([4, 5]);
	});
});
describe("observed delivery time", () => {
	it("deduplicates re-asks, clips at PR open, preserves missing ends, and unions overlapping waits", () => {
		const mark = (event: string, id: string, start: number) => ({ kind: "clock", event, id, start });
		const rows = [mark("answered", "1", 70), mark("asked", "1", 10), mark("asked", "1", 30),
		mark("paused", "2", 40), mark("resumed", "2", 80), mark("pr-open", "0", 75),
		mark("asked", "3", 72), mark("asked", "4", 90), mark("answered", "5", 30)];
		expect(timingSummary(rows)).toEqual({ ownerMs: 60, pausedMs: 35, unionMs: 65, pending: 1, unmatched: 1, prOpened: true });
		expect(timingSummary([mark("answered", "9", 10), mark("pr-open", "0", 15), mark("asked", "9", 20)])?.unmatched).toBe(1);
		expect(timingSummary([])).toBeUndefined();
	});
});

it("refers an invalid probability distribution to the owner", () => {
	expect(readChoiceOrder({ type: "choice", choice: "implement", probabilities: { implement: .95, owner: .65 } }, ["implement", "owner"]).ok).toBe(false);
});

it("requires access to the material for either verdict and separates optional checks", () => {
	for (const verdict of ["PASS", "FAIL"]) {
		expect(reviewAccess("Reviewed input: unavailable", "diff", verdict)).toBeDefined();
		expect(reviewAccess("Reviewed input: plan", "diff", verdict)).toBeDefined();
	}
	expect(reviewAccess("Reviewed input: diff\nCould not verify: the diff", "diff")).toBeDefined();
	expect(reviewAccess("Reviewed input: diff\nCould not verify: optional: post-release metric", "diff")).toBeUndefined();
});

describe("plan and diff review routing", () => {
	const implementation = { stage: "implementation", detail: "Trace the decided behavior in the diff" };
	const release = { stage: "post-release", detail: "Check the released count", source: "reader.ts:3", owner: "Team A", due: "2030-02-28" };
	const plan = "reader.ts:3 | Team A | 2030-02-28";
	const allowed = (items: unknown, line = plan, readable = true) => {
		const field = JSON.stringify(items);
		return planLimitAllowsHandoff("Could not verify: " + field, field, line, () => readable);
	};
	it("accepts only explicit, settled limitations in one saved reviewer field", () => {
		expect(allowed([implementation, release])).toBe(true);
		expect(allowed([implementation, { stage: "design", detail: "Which counter?" }])).toBe(false);
		expect(allowed([release], plan, false)).toBe(false);
		for (const line of ["reader.ts:30 | Team A | 2030-02-28", "reader.ts:3 | Team Alpha | 2030-02-28", "Team A | 2030-02-28\\nreader.ts:3", "reader.ts:3 | Team A"]) {
			expect(allowed([release], line)).toBe(false);
		}
		expect(allowed([{ ...release, due: "2030-02-30" }], plan.replace("28", "30"))).toBe(false);
		expect(allowed([])).toBe(false);
		const missed = "I could not inspect the caller.";
		expect(planLimitAllowsHandoff("Could not verify: " + missed, missed, plan, () => true)).toBe(false);
		expect(planLimitAllowsHandoff("Could not verify: none\\nCould not verify: " + missed, undefined, plan, () => true)).toBe(false);
		expect(planLimitAllowsHandoff("", undefined, plan, () => true)).toBe(false);
		expect(planLimitAllowsHandoff("Could not verify: none", undefined, plan, () => true)).toBe(true);
	});
	it("keeps a delta only for small, inert changes under the configured plan directory", () => {
		const doc = "proposals/design.md";
		const impact = (up: string[], own: string[], inert = true, cosmetic = true) =>
			rebaseImpact(up, own, () => inert, () => cosmetic, planDocIn("proposals"));
		expect(impact([doc], [])).toBe("unrelated");
		expect(impact([doc], [doc])).toBe("delta");
		expect(impact([doc], [doc], true, false)).toBe("full");
		expect(impact([doc], [], false)).toBe("full");
		for (const path of ["docs/plans/default.md", "proposals/SKILL.md", "caller.ts"]) expect(impact([path], [])).toBe("full");
	});
});
