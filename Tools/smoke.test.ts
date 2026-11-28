// One run through the gate on a throwaway repository, with two fake reviewers (command seats) and a command decider:
// plan round, proceed, two failed diff rounds, the decision, the round it buys, precheck and the approval.
import { expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const tools = import.meta.dir;
const root = realpathSync(mkdtempSync(join(tmpdir(), "shepherd-smoke-")));
const repo = join(root, "repo");
const fake = join(root, "fake");
const env = { ...process.env, SHEPHERD_HOME: join(root, "home"), FAKE: fake };
const sh = (command: string) => {
	const r = spawnSync("sh", ["-c", command], { cwd: repo, env, encoding: "utf8" });
	return { code: r.status, out: `${r.stdout}${r.stderr}` };
};
// Through the launcher, so `SHEPHERD_RUNTIME=node bun test` runs the same flow on Node.
const shepherd = join(tools, "../bin/shepherd");
const gate = (args: string) => sh(`${shepherd} gate ${args}`);
const seat = (name: string, review: string) => writeFileSync(join(fake, name), review);
const PASS = "Could not verify: none\nBLOCKING: 0\nVERDICT: PASS\n";
const PLAN_PASS = "Could not verify: none\nSCORES: Correctness 10, Blast radius 10, Delivery effort and reuse 9, Proof of outcome 9\nBLOCKING: 0\nVERDICT: PASS\n";
const FAIL = "BLOCKING: greet() drops the name it is given, a.ts:1\nCould not verify: none\nBLOCKING: 1\nVERDICT: FAIL\n";

const reviewer = (name: string) => ({ family: name, runner: "command", model: name, effort: "high", minutes: 1, command: ["sh", "-c", 'cat "$FAKE/{model}"'] });
const settings = {
	simplify: null,
	plan: { count: 2, seats: { gemini: null, codex: null, claude: null, a: reviewer("a"), b: reviewer("b") } },
	diff: { count: 2, seats: { gemini: null, codex: null, claude: null, a: reviewer("a"), b: reviewer("b") } },
	decision: { by: { command: ["sh", "-c", `cat >/dev/null; echo '{"action":"review","reason":"the repair was checked on the failing input"}'`] } },
};

it("carries a change from plan to approval on the settings' reviewers and decider", () => {
	mkdirSync(repo, { recursive: true });
	mkdirSync(fake);
	writeFileSync(join(repo, "shepherd.config.json"), JSON.stringify(settings));
	writeFileSync(join(repo, "a.ts"), "export const greet = () => `hello`;\n");
	expect(sh("git init -q -b main && git add -A && git -c user.name=t -c user.email=t@t commit -q -m base && git checkout -q -b ABC-1-demo").code).toBe(0);

	// The settings come from the fork point: the working copy cannot lower its own bar, or name another base branch.
	sh("git branch lax main");
	writeFileSync(join(repo, "shepherd.config.json"), JSON.stringify({ ...settings, base: "lax", plan: { ...settings.plan, bar: 10 } }));
	const roster = gate("roster --stale-ok");
	expect(roster.out).toContain("plan bar 38/40");
	expect(roster.out).toContain("base main;");
	expect(JSON.parse(gate("workspace ABC-2-next").out)).toMatchObject({ branch: "ABC-2-next", path: join(root, "repo-worktrees/ABC-2-next"), create: `git worktree add -b ABC-2-next ${join(root, "repo-worktrees/ABC-2-next")} main` });
	expect(roster.out).toMatch(/plan\s+a\s+command\s+a high, 1m/);
	expect(roster.out).toContain("decision: command:sh after 2/2 failed rounds");
	sh("git checkout -q shepherd.config.json");

	// Plan round and its decision.
	mkdirSync(join(repo, "docs/plans"), { recursive: true });
	mkdirSync(join(repo, ".shepherd/tmp"), { recursive: true });
	writeFileSync(join(repo, "docs/plans/abc-1-demo.md"), "# Plan\n\n## Acceptance criteria\n1. greet(name) returns `hello <name>`. (kept)\n\n## Files to touch\n- a.ts\n");
	writeFileSync(join(repo, ".shepherd/tmp/m.md"), "Review the plan docs/plans/abc-1-demo.md for ABC-1.\n");
	seat("a", PLAN_PASS);
	seat("b", PLAN_PASS);
	expect(gate("plan .shepherd/tmp/m.md --author nobody --stale-ok").out).toContain("--author <claude|codex>");
	const plan = gate("plan .shepherd/tmp/m.md --author claude --stale-ok");
	expect(plan.out).toContain("gate: plan run 1");
	expect(plan.code).toBe(0);
	sh("git add -A");
	expect(gate("diff .shepherd/tmp/m.md --author claude --stale-ok").out).toContain("no decision");
	// Settings changed after a round do not apply to it: lowering the bar now is refused until the round is run again.
	mkdirSync(join(root, "home"), { recursive: true });
	writeFileSync(join(root, "home/config.json"), JSON.stringify({ plan: { bar: 10 } }));
	expect(gate("proceed").out).toContain("the settings changed since plan run 1");
	writeFileSync(join(root, "home/config.json"), "{}");
	expect(gate("proceed").out).toContain("Plan: pass run 1 (a 38/40, b 38/40)");

	// Two failed diff rounds, then the next round needs a decision.
	writeFileSync(join(repo, "a.ts"), "export const greet = (name: string) => `hello`;\n");
	sh("git add -A");
	seat("a", FAIL);
	seat("b", PASS);
	expect(gate("diff .shepherd/tmp/m.md --author claude --stale-ok").code).toBe(0);
	expect(gate("diff .shepherd/tmp/m.md --author claude --stale-ok").code).toBe(0);
	const capped = gate("diff .shepherd/tmp/m.md --author claude --stale-ok");
	expect(capped.code).toBe(2);
	expect(capped.out).toContain("diff runs 1 and 2 failed");

	// The decider is the settings' command: the template, the evidence, its pick.
	const template = JSON.parse(gate("decide diff --stale-ok").out);
	expect(Object.keys(template.findings)).toEqual(["a 1"]);
	template.previous = "Added the parameter";
	Object.assign(template.findings["a 1"], { kind: "repair", evidence: "greet('x') returns hello", next: "Interpolate the name and check greet('x')" });
	writeFileSync(join(repo, ".shepherd/tmp/cap.json"), JSON.stringify(template));
	expect(gate("decide diff .shepherd/tmp/cap.json --stale-ok").out).toContain("Cap decision: diff after run 2, command:sh (model), review: the repair was checked on the failing input");

	// The round the decision buys, on the repair.
	writeFileSync(join(repo, "a.ts"), "export const greet = (name: string) => `hello ${name}`;\n");
	sh("git add -A");
	seat("a", PASS);
	const bought = gate("diff .shepherd/tmp/m.md --author claude --stale-ok --cap-decision 2");
	expect(bought.out).toContain("gate: diff run 3");
	expect(bought.code).toBe(0);

	// No approval without precheck on this tree; then approved.
	expect(gate("record").out).toContain("precheck never ran");
	expect(sh(`${shepherd} precheck`).code).toBe(0);
	const record = gate("record");
	expect(record.out).toContain("Rounds: plan 1, diff 3");
	// The pull request shows the policy the rounds ran under and how it differs from the shipped defaults.
	expect(record.out).toMatch(/Policy: [0-9a-f]{10}; plan 2 reviewers at 38\/40, diff 2; decider command:sh .*changed from defaults: .*simplify/);
	expect(record.out).toContain("Approved: diff run 3");
	expect(record.code).toBe(0);

	// The committed head is approved while it is close to its base, and refused once the base has moved past the limit.
	sh("git -c user.name=t -c user.email=t@t commit -q -m change");
	expect(gate("record --head HEAD").out).toContain("Approved: diff run 3");
	sh('git update-ref refs/heads/main $(git -c user.name=t -c user.email=t@t commit-tree "main^{tree}" -p main -m later)');
	writeFileSync(join(root, "home/config.json"), JSON.stringify({ merge: { maxBehind: 0 } }));
	const behind = gate("record --head HEAD");
	expect(behind.out).toContain("is 1 commits behind main, over merge.maxBehind (0)");
	expect(behind.code).toBe(1);
	writeFileSync(join(root, "home/config.json"), "{}");

	// A round the owner lets run without a seat says so in the record.
	expect(gate("diff .shepherd/tmp/m.md --author claude --stale-ok --waive b").code).toBe(0);
	expect(gate("record").out).toMatch(/Reviewers: .*diff run 4 a \(requested, via sh\) high \(waived: b\)/);
	expect(gate("diff .shepherd/tmp/m.md --author claude --stale-ok --waive gemini").out).toContain("--waive names a seat this round would seat: a, b");
	expect(readFileSync(join(root, "home/history.jsonl"), "utf8").split("\n").filter(Boolean).length).toBeGreaterThan(5);
}, 120_000);
