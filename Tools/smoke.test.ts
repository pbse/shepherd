// One run through the gate on a throwaway repository, with two fake reviewers (command seats) and a command decider:
// Plan round, proceed, a failed diff round, the decision, the round it buys, precheck and the approval.
import { expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { appendFileSync, chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const tools = import.meta.dir;
const root = realpathSync(mkdtempSync(join(tmpdir(), "shepherd-smoke-")));
const repo = join(root, "gh-1-demo");
const fake = join(root, "fake");
const env = { ...process.env, PATH: fake + ":" + process.env.PATH, SHEPHERD_HOME: join(root, "home"), FAKE: fake };
const sh = (command: string) => {
	const r = spawnSync("sh", ["-c", command], { cwd: repo, env, encoding: "utf8" });
	return { code: r.status, out: `${r.stdout}${r.stderr}` };
};
// Through the launcher, so `SHEPHERD_RUNTIME=node bun test` runs the same flow on Node.
const install = join(root, "skill");
for (const path of ["bin", "Tools", "shepherd.defaults.json"]) cpSync(join(tools, "..", path), join(install, path), { recursive: true });
const shepherd = join(install, "bin/shepherd");
const gate = (args: string) => sh(`${shepherd} gate ${args}`);
const seat = (name: string, review: string) => writeFileSync(join(fake, name), review);
function saveChecks(root: string, result: string, kind: string, reference: string, observed: string, input: string, control: string) {
	const data = JSON.parse(result);
	expect(data.checks.length).toBe(1);
	const check = data.checks[0];
	check.kind = kind;
	check.reference = reference;
	check.neighbor = { input, expected: control };
	writeFileSync(join(root, data.trace), JSON.stringify({
		version: data.version, tree: data.tree, results: [{ at: check.at, executed: kind === "run",
			samples: [{ input: check.original.input, observed }, { input, observed: control }] }],
	}));
	const path = ".shepherd/tmp/checked.json";
	writeFileSync(join(root, path), JSON.stringify(data));
	return path;
}

const PASS = "Reviewed input: diff\nCould not verify: none\nBLOCKING: 0\nVERDICT: PASS\n";
const PLAN_PASS = "Reviewed input: plan\nCould not verify: none\nSCORES: Correctness 10, Blast radius 10, Delivery effort and reuse 9, Proof of outcome 9\nBLOCKING: 0\nVERDICT: PASS\n";
const FAIL = "Reviewed input: diff\nBLOCKING: greet() drops the name it is given, a.ts:1\nRepair case: {\"input\":\"one name\",\"at\":\"greeting\",\"before\":\"hello\",\"expected\":\"hello Ada\"}\nCould not verify: none\nBLOCKING: 1\nVERDICT: FAIL\n";

const reviewer = (name: string) => ({ family: name, runner: "command", model: name, effort: "high", minutes: 1, command: ["sh", "-c", 'cat "$FAKE/{model}"'] });
const settings = {
	github: { repository: "example/demo" },
	simplify: null,
	hooks: { implement: ["team/SKILL.md"], diff: ["team/SKILL.md"], ci: ["team/SKILL.md"], merge: ["team/SKILL.md"] },
	precheck: { steps: [{ name: "greeting", run: 'node --experimental-strip-types --input-type=module -e \'import { greet } from "./a.ts"; if (greet("Ada") !== "hello Ada") process.exit(1)\'' }] },
	plan: { count: 2, seats: { gemini: null, codex: null, claude: null, a: reviewer("a"), b: reviewer("b") } },
	diff: { count: 2, seats: { gemini: null, codex: null, claude: null, a: reviewer("a"), b: reviewer("b") } },
	decision: { after: { plan: 2, diff: 1 }, ceiling: 7, by: { command: ["sh", "-c", `cat >"$FAKE/decision-input"; echo '{"action":"review","reason":"the repair was checked on the failing input"}'`] } },
};

it("carries a change from plan to approval on the settings' reviewers and decider", () => {
	mkdirSync(repo, { recursive: true });
	mkdirSync(fake);
	mkdirSync(join(repo, "team"));
	writeFileSync(join(repo, "team/SKILL.md"), "Read the greeting in a.ts and record what it returns.");
	writeFileSync(join(repo, "shepherd.config.json"), JSON.stringify(settings));
	writeFileSync(join(repo, "a.ts"), "export const greet = () => `hello`;\n");
	expect(sh("git init -q -b main && git add -A && git -c user.name=t -c user.email=t@t commit -q -m base && git checkout -q -b ABC-1-demo").code).toBe(0);

	// The settings come from the fork point: the working copy cannot lower its own bar, or name another base branch.
	sh("git branch lax main");
	writeFileSync(join(repo, "shepherd.config.json"), JSON.stringify({ ...settings, base: "lax", plan: { ...settings.plan, bar: 10 } }));
	const roster = gate("roster --stale-ok");
	expect(roster.out).toContain("plan bar 38/40");
	expect(roster.out).toContain("base main;");
	expect(JSON.parse(gate("workspace ABC-2-next").out)).toMatchObject({ branch: "ABC-2-next", path: join(root, "gh-1-demo-worktrees/ABC-2-next"), create: `git worktree add --no-track -b ABC-2-next ${join(root, "gh-1-demo-worktrees/ABC-2-next")} main` });
	expect(roster.out).toMatch(/plan\s+a\s+command\s+a high, 1m/);
	expect(roster.out).toContain("decision: command:sh after 2/1 failed rounds");
	sh("git checkout -q shepherd.config.json");

	expect(gate('review-instruction diff advance "one checked repair"').code).toBe(0);
	// Plan round and its decision.
	mkdirSync(join(repo, "docs/plans"), { recursive: true });
	mkdirSync(join(repo, ".shepherd/tmp"), { recursive: true });
	writeFileSync(join(repo, "docs/plans/abc-1-demo.md"), "# Plan\n\n## Acceptance criteria\n1. greet(name) returns `hello <name>`. (kept)\n\n## Files to touch\n- a.ts\n");
	writeFileSync(join(repo, ".shepherd/tmp/m.md"), "Review the plan docs/plans/abc-1-demo.md for ABC-1.\n");
	seat("a", PLAN_PASS);
	seat("b", PLAN_PASS);
	expect(gate("plan .shepherd/tmp/m.md --author nobody --stale-ok").out).toContain("--author <claude|codex>");
	// The key a simplicity line carries: the plan round's tree counts the untracked plan, which git write-tree leaves out.
	const key = gate("tree").out.trim();
	expect(key).toMatch(/^[0-9a-f]{10}\/[0-9a-f]{10}$/);
	expect(key.split("/")[1]).not.toBe(sh("git write-tree").out.trim().slice(0, 10));
	const plan = gate("plan .shepherd/tmp/m.md --author claude --stale-ok");
	expect(plan.out).toContain(`gate: plan run 1, tree ${key.split("/")[1]}`);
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
	const perform = (stage: string) => {
		const next = JSON.parse(gate("hook " + stage).out);
		expect(next.instructions).toStartWith("Read the greeting");
		const observed = readFileSync(join(repo, "a.ts"), "utf8").trim();
		const result = spawnSync(shepherd, ["gate", "hook", ...stage.split(" "), "--done", next.token, observed], { cwd: repo, env });
		expect(result.status).toBe(0);
	};
	expect(gate("diff .shepherd/tmp/m.md --author claude --stale-ok").out).toContain("gate hook implement");
	perform("implement");

	// The configured one-round cap applies even on the first failure. Then the next round needs a decision.
	writeFileSync(join(repo, "a.ts"), "export const greet = (name: string) => `hello`;\n");
	sh("git add -A");
	seat("a", FAIL);
	seat("b", PASS);
	perform("diff");
	const failed = gate("diff .shepherd/tmp/m.md --author claude --stale-ok");
	expect(failed.code).toBe(0);
	expect(failed.out).toContain("decide diff");
	expect(sh(`${shepherd} precheck`).code).toBe(1);
	expect(gate("clock gh-1-demo asked 10 repair").code).toBe(2);
	writeFileSync(join(repo, ".shepherd/tmp/issue.json"), JSON.stringify({ identifier: "gh-1", description: "Fix greeting", state: { name: "In progress" } }));
	const handoff = gate('handoff --issue .shepherd/tmp/issue.json --next "The owner said to wait until tomorrow."');
	expect(handoff.out).toContain("Handoff note: The owner said to wait until tomorrow.");
	// The comment is posted to the ticket: it names the worktree and the review file, never this machine's paths.
	expect(handoff.out).toContain("Worktree: gh-1-demo, branch ABC-1-demo");
	expect(handoff.out).toContain("(diff-1-a.md)");
	expect(handoff.out).not.toContain(root);
	expect(handoff.out).toMatch(/Next: Follow the owner's explicit instructions and standing permissions first\. Use this route only when neither applies\. Run gate\.ts decide diff/);
	const other = join(root, "operator checkout");
	expect(sh(`git worktree add -q -b operator "${other}" main`).code).toBe(0);
	const askFromOther = (id: string, reason: string) => spawnSync(shepherd, ["gate", "clock", "gh-1-demo", "asked", id, reason], { cwd: other, env, encoding: "utf8" });
	expect(askFromOther("20", "repair").status).toBe(2);
	expect(askFromOther("21", "permission").status).toBe(0);
	const capped = gate("diff .shepherd/tmp/m.md --author claude --stale-ok");
	expect(capped.code).toBe(2);
	expect(capped.out).toContain("diff runs 1 failed");

	// The decider is the settings' command: the template, the evidence, its pick.
	expect(gate("clock gh-1-demo answered 21").code).toBe(0);
	expect(gate('diff .shepherd/tmp/m.md --author claude --stale-ok --more-rounds "yes to the fixture"').out).toContain("decide diff");
	expect(gate('diff .shepherd/tmp/m.md --author claude --stale-ok --more-rounds "one checked repair"').out).toContain("--repair-checks");
	const template = JSON.parse(gate("decide diff --stale-ok").out);
	expect(Object.keys(template.findings)).toEqual(["a 1"]);
	template.previous = "Added the parameter";
	Object.assign(template.findings["a 1"], { kind: "repair", evidence: "greet('x') returns hello", next: "Interpolate the name and check greet('x')" });
	writeFileSync(join(repo, ".shepherd/tmp/cap.json"), JSON.stringify(template));
	const original = { before: "hello", input: "one name", expected: "hello Ada", observed: "hello Ada" };
	const neighbor = { input: "another name", expected: "hello Lin", observed: "wrong name" };
	const finding = template.findings["a 1"];
	const resultFile = join(repo, ".shepherd/tmp/result.json");
	const saveResult = (name: string) => writeFileSync(resultFile, JSON.stringify({ greeting: name }));
	saveResult("wrong name");
	finding.kind = "private";
	writeFileSync(join(repo, ".shepherd/tmp/cap.json"), JSON.stringify(template));
	expect(gate("decide diff .shepherd/tmp/cap.json --stale-ok").out).toContain("private-context");
	expect(existsSync(join(fake, "decision-input"))).toBe(false);
	expect(askFromOther("11", "repair").status).toBe(0);
	expect(gate('review-instruction diff 21 "yes to the fixture"').code).toBe(2);
	expect(gate("clock gh-1-demo answered 11").code).toBe(0);
	expect(gate('review-instruction diff 11 "review the greeting"').code).toBe(0);
	expect(gate('diff .shepherd/tmp/m.md --author claude --stale-ok --more-rounds "review the greeting"').out).toContain("--repair-checks");
	finding.kind = "repair";
	finding.checks = { at: "greeting", reference: "local-evidence-marker", original, neighbor: { ...neighbor, observed: neighbor.expected, result: { file: "result.json", path: ["greeting"] } } };
	writeFileSync(join(repo, ".shepherd/tmp/cap.json"), JSON.stringify(template));
	const mismatch = gate("decide diff .shepherd/tmp/cap.json --stale-ok");
	expect(mismatch.code).toBe(2);
	expect(mismatch.out).toContain('a 1 neighbor: expected "hello Lin", observed "wrong name"');
	expect(gate("clock gh-1-demo asked 12 repair").code).toBe(2);
	expect(gate("clock ABC-99-pickup asked 1 repair").code).toBe(2);
	expect(gate("clock ABC-99-pickup asked 1 permission").code).toBe(0);
	expect(readFileSync(join(root, "home/history.jsonl"), "utf8")).not.toContain("wrong name");
	// Re-read the result emitted by a separate repair probe. The reviewed tree stays fixed.
	const probe = join(fake, "greet-probe.cjs");
	writeFileSync(probe, 'console.log("hello " + process.argv[2])');
	saveResult(spawnSync(process.execPath, [probe, "Lin"], { encoding: "utf8" }).stdout.trim());
	writeFileSync(join(repo, ".shepherd/tmp/cap.json"), JSON.stringify(template));
	writeFileSync(join(repo, ".shepherd/tmp/proof.json"), JSON.stringify({ run: 1, findings: template.findings }));
	expect(gate('diff .shepherd/tmp/m.md --author claude --stale-ok --repair-checks .shepherd/tmp/proof.json --more-rounds "yes to the fixture"').out).toContain("decide diff");
	expect(existsSync(join(fake, "decision-input"))).toBe(false);
	expect(gate("decide diff .shepherd/tmp/cap.json --stale-ok").out).toContain("Cap decision: diff after run 1, command:sh (model), review: the repair was checked on the failing input");

	expect(askFromOther("22", "repair").stderr).toContain("--cap-decision 1");
	expect(gate("diff .shepherd/tmp/m.md --author codex --stale-ok --cap-decision 1").out).toContain("the author changed");
	expect(askFromOther("23", "repair").status).toBe(0);
	expect(readFileSync(join(fake, "decision-input"), "utf8")).not.toContain("local-evidence-marker");
	expect(readFileSync(join(fake, "decision-input"), "utf8")).not.toContain(template.promise);

	// The round the decision buys, on the repair.
	writeFileSync(join(repo, "a.ts"), "export const greet = (name: string) => `hello ${name}`;\n");
	sh("git add -A");
	const primary = join(repo, ".git/shepherd/diff-1-a.md");
	writeFileSync(primary, "unreadable");
	seat("a", PASS);
	perform("diff");
	const buy = "diff .shepherd/tmp/m.md --author claude --stale-ok --cap-decision 1";
	expect(gate(buy).out).toContain("gate cases diff");
	const greeting = (name: string) => sh(`node --experimental-strip-types --input-type=module -e 'import { greet } from "./a.ts"; console.log(greet("${name}"))'`).out.split("\n")[0];
	const trace = () => saveChecks(repo, gate("cases diff").out, "run", "greet(name)", greeting("Ada"), "another name", greeting("Lin"));
	const path = trace();
	const checked = join(repo, path);
	const stale = JSON.parse(readFileSync(checked, "utf8"));
	stale.tree = "different";
	writeFileSync(checked, JSON.stringify(stale));
	expect(gate(buy + " --cases " + path).out).toContain("Stale");
	const bought = gate(buy + " --cases " + trace());
	expect(bought.out, bought.out).toContain("gate: diff run 2");
	expect(bought.code).toBe(0);

	// No approval without precheck on this tree; then approved.
	expect(gate("record").out).toContain("precheck never ran");
	expect(sh(`${shepherd} precheck`).code).toBe(0);
	const record = gate("record");
	expect(record.out).toContain("Rounds: plan 1, diff 2");
	// The pull request shows the policy the rounds ran under and how it differs from the shipped defaults.
	expect(record.out).toMatch(/Policy: [0-9a-f]{10}; plan 2 reviewers at 38\/40, diff 2; decider command:sh after 2\/1 failed rounds, the owner from 7\/7; simplicity pass off; changed from defaults: .*decision\.ceiling/);
	expect(record.out).toContain("Approved: diff run 2");
	expect(record.code).toBe(0);

	// The owner approved the old commit. A later equivalent tree still needs fresh approval.
	writeFileSync(join(fake, "gh"), '#!/bin/sh\nif [ "$2" = view ]; then echo \'{"state":"OPEN","isDraft":false,"baseRefName":"main","headRefOid":"1111111111111111111111111111111111111111","labels":[]}\'; else exit 1; fi\n');
	chmodSync(join(fake, "gh"), 0o755);
	expect(gate("merge 1 --head 2222222222222222222222222222222222222222 --approved yes").out).toContain("changed since approval");
	expect(gate("merge 1 --approved yes").out).toContain("--head");
	// The committed head is approved while it is close to its base, and refused once the base has moved past the limit.
	sh("git -c user.name=t -c user.email=t@t commit -q -m change");
	writeFileSync(join(repo, ".git/shepherd/diff-2-a.md"), "corrupt");
	expect(gate("record --head HEAD").out).toContain("Approved: diff run 2");
	const host = (checks: string) => {
		writeFileSync(join(fake, "gh"), `#!/bin/sh
case "$2" in
view) if [ "$5" = "headRefOid" ]; then git rev-parse HEAD; else printf '{"state":"OPEN","isDraft":false,"baseRefName":"main","headRefOid":"%s","labels":[]}' "$(git rev-parse HEAD)"; fi ;;
checks) echo '${checks}' ;;
*) exit 1 ;;
esac\n`);
	};
	const merge = () => gate("merge 1 --head " + sh("git rev-parse HEAD").out.trim() + " --approved yes");
	host('[{"name":"test","bucket":"fail"}]');
	expect(merge().out).toContain("gate hook ci --pr 1");
	perform("ci --pr 1");
	expect(gate("hook merge --pr 1").out).toContain("not green");
	host('[{"name":"test","bucket":"pass"}]');
	perform("merge --pr 1");
	expect(gate("merge 1 --head " + sh("git rev-parse HEAD").out.trim()).code).toBe(2);
	// Avoid external writes. Only the merge adapter is replaced, and it writes this fixture's exact head.
	writeFileSync(join(root, "home/config.json"), JSON.stringify({ merge: { command: 'echo {sha} > "$FAKE/merged"' } }));
	expect(merge().code).toBe(0);
	expect(readFileSync(join(fake, "merged"), "utf8").trim()).toBe(sh("git rev-parse HEAD").out.trim());
	sh("git -c user.name=t -c user.email=t@t commit --allow-empty -qm 'new head'");
	expect(merge().out).toContain("gate hook ci --pr 1");
	writeFileSync(join(root, "home/config.json"), "{}");
	sh('git update-ref refs/heads/main $(git -c user.name=t -c user.email=t@t commit-tree "main^{tree}" -p main -m later)');
	writeFileSync(join(root, "home/config.json"), JSON.stringify({ merge: { maxBehind: 0 } }));
	const behind = gate("record --head HEAD");
	expect(behind.out).toContain("is 1 commits behind main, over merge.maxBehind (0)");
	expect(behind.code).toBe(1);
	writeFileSync(join(root, "home/config.json"), "{}");

	// A later delivery can split from the same decided plan. A change to its criteria breaks that binding.
	const baselineBeforeSplit = sh("git rev-parse main").out.trim();
	const splitDir = join(root, "split");
	expect(sh(`git worktree add -q -b gh-10-split "${splitDir}" HEAD`).code).toBe(0);
	const splitGate = (...args: string[]) => spawnSync(shepherd, ["gate", ...args], { cwd: splitDir, env, encoding: "utf8" });
	expect(sh("git update-ref refs/heads/main HEAD").code).toBe(0);
	expect(splitGate("proceed", "--split", "gh-1-demo").status).toBe(0);
	const changedPlan = join(splitDir, "docs/plans/abc-1-demo.md");
	writeFileSync(changedPlan, readFileSync(changedPlan, "utf8").replace("hello <name>", "goodbye <name>"));
	expect(spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qam", "change criteria"], { cwd: splitDir, env }).status).toBe(0);
	const newBase = spawnSync("git", ["rev-parse", "HEAD"], { cwd: splitDir, encoding: "utf8" }).stdout.trim();

	expect(sh(`git update-ref refs/heads/main ${newBase}`).code).toBe(0);
	expect(splitGate("proceed", "--split", "gh-1-demo").status).toBe(2);
	expect(sh(`git update-ref refs/heads/main ${baselineBeforeSplit}`).code).toBe(0);

	// A round the owner lets run without a seat says so in the record.
	expect(gate("diff .shepherd/tmp/m.md --author claude --stale-ok --waive b --cases " + trace()).code).toBe(0);
	expect(gate("record").out).toMatch(/Reviewers: .*diff run 3 a \(requested, via sh\) high \(waived: b\)/);
	expect(gate("diff .shepherd/tmp/m.md --author claude --stale-ok --waive gemini --cases " + trace()).out).toContain("--waive names a seat this round would seat: a, b");
	expect(gate("clock gh-1-demo asked 1 scope").code).toBe(0);
	expect(gate("clock gh-1-demo answered 1").code).toBe(0);
	expect(gate("clock gh-1-demo pr-open 0").code).toBe(0);
	expect(gate("cap-report").out).toContain("gh-1-demo");
	expect(readFileSync(join(root, "home/history.jsonl"), "utf8").split("\n").filter(Boolean).length).toBeGreaterThan(5);
}, 120_000);

it("uses the remote default branch and prints a usable worktree command for a path with spaces", () => {
	const checkout = join(root, "project with spaces");
	mkdirSync(checkout);
	const run = (command: string, args: string[]) => spawnSync(command, args, { cwd: checkout, env, encoding: "utf8" });
	expect(run("git", ["init", "-q", "-b", "trunk"]).status).toBe(0);
	expect(run("git", ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "--allow-empty", "-qm", "base"]).status).toBe(0);
	run("git", ["remote", "add", "origin", checkout]);
	run("git", ["update-ref", "refs/remotes/origin/trunk", "HEAD"]);
	run("git", ["symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/trunk"]);
	expect(run(shepherd, ["gate", "cap-report"]).stdout).not.toContain("gh-1-demo");
	const output = run(shepherd, ["gate", "workspace", "gh-9-one"]);
	expect(output.status).toBe(0);
	const command = JSON.parse(output.stdout);
	expect(command.baseRef).toBe("origin/trunk");
	expect(run("sh", ["-c", command.create]).status).toBe(0);
	mkdirSync(join(command.path, "app"));
	writeFileSync(join(root, "home/config.json"), JSON.stringify({ workspace: { create: 'cd "{path}/app"' } }));
	try {
		const custom = JSON.parse(run(shepherd, ["gate", "workspace", "gh-9-one"]).stdout);
		expect(run("sh", ["-c", custom.create]).status).toBe(0);
	} finally { writeFileSync(join(root, "home/config.json"), "{}"); }
	expect(run(shepherd, ["gate", "workspace", ".."]).status).toBe(2);
});

it("routes a capped plan from the main checkout until the current run has an owner referral", () => {
	const delivery = "gh-27-plan";
	const work = join(root, delivery);
	expect(sh(`git worktree add -q -b ${delivery} "${work}" main`).code).toBe(0);
	mkdirSync(join(work, ".shepherd/tmp"), { recursive: true });
	writeFileSync(join(work, ".shepherd/tmp/plan.md"), "Review the greeting plan.");
	const local = (...args: string[]) => spawnSync(shepherd, ["gate", ...args], { cwd: work, env, encoding: "utf8" });
	expect(local("review-instruction", "plan", "advance", "one checked repair").status).toBe(0);
	mkdirSync(join(work, "docs/plans"), { recursive: true });
	writeFileSync(join(work, "docs/plans/gh-27.md"), "# Plan\n\n## Acceptance criteria\n1. Keep the name. (kept)\n");
	const failedPlan = PLAN_PASS.replace("Correctness 10", "Correctness 7").replace("BLOCKING: 0", "BLOCKING: misses the caller\nRepair case: {\"input\":\"caller\",\"at\":\"name\",\"before\":\"lost\",\"expected\":\"kept\"}\nBLOCKING: 1").replace("VERDICT: PASS", "VERDICT: FAIL");
	seat("a", failedPlan);
	seat("b", PLAN_PASS);
	const review = () => spawnSync(shepherd, ["gate", "plan", ".shepherd/tmp/plan.md", "--author", "claude", "--stale-ok"], { cwd: work, env, encoding: "utf8" });
	expect(review().status).toBe(0);
	const file = saveChecks(work, local("cases", "plan").stdout, "inspection", "plan line 4", "kept", "empty name", "empty");
	const second = local("plan", ".shepherd/tmp/plan.md", "--author", "claude", "--stale-ok", "--cases", file);
	expect(second.status).toBe(0);
	expect(second.stdout).toContain("decide plan");
	expect(gate(`clock ${delivery} asked 15 repair`).out).toContain("decide plan");
	expect(gate(`clock ${delivery} asked 16 scope`).code).toBe(0);
	const advance = spawnSync(shepherd, ["gate", "proceed"], { cwd: work, env, encoding: "utf8" });
	expect(advance.stderr).toContain("decide plan");
	const meta = spawnSync("git", ["rev-parse", "--absolute-git-dir"], { cwd: work, encoding: "utf8" }).stdout.trim();
	const receipt = join(meta, "shepherd/receipts.jsonl");
	appendFileSync(receipt, JSON.stringify({ kind: "gate", stage: "diff", run: 1, void: true, seats: [] }) + "\n");
	expect(gate(`clock ${delivery} asked 19 repair`).code).toBe(2);
	const referral = { kind: "cap", action: "owner", reason: "configured owner", stage: "plan" };
	appendFileSync(receipt, JSON.stringify({ ...referral, run: 1 }) + "\n");
	expect(gate(`clock ${delivery} asked 17 repair`).code).toBe(2);
	appendFileSync(receipt, JSON.stringify({ ...referral, run: 2 }) + "\n");
	expect(gate(`clock ${delivery} asked 18 repair`).code).toBe(0);
	// Simulate the loss of the second saved review on a legacy installation.
	const old = readFileSync(receipt, "utf8").trim().split("\n").map(line => JSON.parse(line));
	const missing = old.find(row => row.kind === "gate" && row.stage === "plan" && row.run === 2);
	delete missing.items;
	missing.seats[0].attempts = [];
	writeFileSync(receipt, old.map(row => JSON.stringify(row)).join("\n")+"\n");
	seat("a", PLAN_PASS);
	const launch = (...args: string[]) => local("plan", ".shepherd/tmp/plan.md", "--author", "claude", "--stale-ok", ...args);
	expect(launch("--more-rounds", "one checked repair", "--reread").status).toBe(2);
	expect(local("review-instruction", "plan", "direct", "read the same plan again", "--reread").status).toBe(0);
	expect(launch("--more-rounds", "read the same plan again", "--reread").stdout).toContain("gate: plan run 3");
	expect(launch("--more-rounds", "one checked repair").status).toBe(2);
	expect(launch("--more-rounds", "read the same plan again", "--reread").status).toBe(2);
}, 120_000);

it("hands settled evidence to the diff and reviews a changed target branch", () => {
	const project = join(root, "evidence");
	const upstream = join(root, "target.git");
	const home = join(root, "evidence-home");
	mkdirSync(project);
	mkdirSync(fake, { recursive: true });
	mkdirSync(home);
	const run = (program: string, args: string[]) => {
		const r = spawnSync(program, args, { cwd: project, env: { ...env, SHEPHERD_HOME: home }, encoding: "utf8" });
		return { code: r.status, out: r.stdout + r.stderr };
	};
	const git = (...args: string[]) => {
		const result = run("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args]);
		expect(result.code, result.out).toBe(0);
		return result.out.trim();
	};
	const gate = (...args: string[]) => run(shepherd, ["gate", ...args]);
	const review = (stage: string, ...args: string[]) => gate(stage, ".shepherd/tmp/input", "--author", "claude", "--stale-ok", ...args);
	git("init", "-q", "-b", "release");
	writeFileSync(join(home, "config.json"), JSON.stringify({ base: "release", remote: "team" }));
	writeFileSync(join(project, "shepherd.config.json"), JSON.stringify({
		...settings, hooks: {}, precheck: { steps: [{ name: "source", run: "test -s reader.ts" }] }, plansDir: "proposals",
		decision: { ...settings.decision, by: { command: ["sh", "-c", 'cat >/dev/null; echo \'{"action":"implement","reason":"the diff can verify the settled behavior"}\''] } },
	}));
	writeFileSync(join(project, "reader.ts"), "export const count = 1;\n");
	git("add", "."); git("commit", "-qm", "base");
	git("clone", "--bare", ".", upstream);
	git("remote", "add", "team", upstream); git("fetch", "team"); git("checkout", "-qb", "feature");
	mkdirSync(join(project, "proposals"));
	mkdirSync(join(project, ".shepherd/tmp"), { recursive: true });
	writeFileSync(join(project, ".shepherd/tmp/input"), "Inspect the recorded count.");
	writeFileSync(join(project, "proposals/demo.md"), "# Plan\n\n## Acceptance criteria\nKeep the recorded count.\n\n## Readback\nreader.ts:1 — Example team — 2030-02-28\n");
	const limitation = [{ stage: "post-release", detail: "read the released count", source: "reader.ts:1", owner: "Example team", due: "2030-02-28" }];
	seat("a", PLAN_PASS.replace("Could not verify: none", "Could not verify: " + JSON.stringify(limitation))
		.replace("Correctness 10", "Correctness 7").replace("BLOCKING: 0", "BLOCKING: Check the recorded count in the diff, reader.ts:1\nRepair case: {\"input\":\"one row\",\"at\":\"count\",\"before\":\"none\",\"expected\":\"1\"}\nBLOCKING: 1").replace("VERDICT: PASS", "VERDICT: FAIL"));
	seat("b", PLAN_PASS);
	expect(review("plan").code).toBe(0);
	const results = (stage: string) => saveChecks(project, gate("cases", stage).out, stage === "plan" ? "inspection" : "run", "reader.ts:1",
		run("node", ["--experimental-strip-types", "--input-type=module", "-e", 'import {count} from "./reader.ts"; console.log(count)']).out.split("\n")[0], "no rows", "0");
	expect(review("plan", "--cases", results("plan")).code).toBe(0);
	const packet = JSON.parse(gate("decide", "plan").out);
	packet.previous = "The plan identifies the source of the count.";
	const item = packet.findings["a 1"];
	Object.assign(item, { kind: "diff-proof", evidence: "The plan names the counter.", next: "Read the counter in the diff." });
	delete item.checks;
	writeFileSync(join(project, ".shepherd/tmp/evidence.json"), JSON.stringify(packet));
	const decide = gate("decide", "plan", ".shepherd/tmp/evidence.json");
	expect(decide.out).toContain("implement");
	expect(gate("proceed", "--cap-decision", "2").code).toBe(0);
	git("add", "proposals");
	seat("a", PASS); seat("b", PASS);
	expect(review("diff").out).toContain("gate cases diff");
	const runDiff = (...args: string[]) => review("diff", ...args, "--cases", results("diff"));
	expect(runDiff().code).toBe(0);
	git("commit", "-qm", "proposal");
	const diffPrompt = (round: number) => readFileSync(join(project, ".git/shepherd/diff-" + round + "-prompt.md"), "utf8");
	expect(diffPrompt(1)).toContain("read the released count");
	expect(diffPrompt(1)).toContain("wrong operator or release decision");
	git("checkout", "-q", "release");
	writeFileSync(join(project, "target.ts"), "export const release = 2;\n");
	git("add", "target.ts"); git("commit", "-qm", "change target behavior"); git("push", "team", "release");
	git("checkout", "-q", "feature");
	// A stale tracking ref ensures the gate actually fetches the configured remote.
	git("update-ref", "refs/remotes/team/release", "release^");
	expect(review("diff").out).toContain("--review-on-current-base");
	git("rebase", "team/release");
	// A clean replay still qualifies without buying another round.
	expect(run(shepherd, ["precheck"]).code).toBe(0);
	const record = gate("record");
	expect(record.out).toContain("Rebase observation:");
	expect(record.out).toContain("Approved: diff run 1");
	expect(review("diff", "--delta").out).toContain("full");
	expect(runDiff().code).toBe(0);
	expect(diffPrompt(2)).toContain("Inspect git diff");
	git("checkout", "-q", "release");
	mkdirSync(join(project, "proposals"));
	writeFileSync(join(project, "proposals/other.md"), "# An unrelated plan\\n");
	git("add", "proposals/other.md"); git("commit", "-qm", "document another proposal"); git("push", "team", "release");
	git("checkout", "-q", "feature");
	expect(runDiff("--delta").code).toBe(0);
	expect(diffPrompt(3)).toContain("unrelated");
	expect(diffPrompt(3)).toContain("Delta input");
	git("remote", "set-url", "team", join(root, "missing.git"));
	expect(review("diff").code).toBe(2);
	expect(review("diff", "--review-on-current-base", "--delta").code).toBe(2);
	expect(runDiff("--review-on-current-base").code).toBe(0);
}, 120_000);

it("lets the decider buy one exact plan wording recheck without passing the diff", () => {
	const project = join(root, "gh-80-wording");
	const home = join(root, "wording-home");
	mkdirSync(project); mkdirSync(home); mkdirSync(fake, { recursive: true });
	const run = (exe: string, ...args: string[]) => {
		const r = spawnSync(exe, args, { cwd: project, env: { ...env, SHEPHERD_HOME: home }, encoding: "utf8" });
		return { status: r.status, out: r.stdout + r.stderr };
	};
	const git = (...args: string[]) => {
		const r = run("git", "-c", "user.name=t", "-c", "user.email=t@t", ...args);
		expect(r.status, r.out).toBe(0);
	};
	const gate = (...args: string[]) => run(shepherd, "gate", ...args);
	const plan = "proposals/result.md";
	const manifest = ".shepherd/tmp/manifest";
	const draft = ".shepherd/tmp/proposed.md";
	const proof = ".shepherd/tmp/packet.json";
	const original = "# Plan\n## Acceptance criteria\nCount only finished work.\n## Readback\nCompare the current status.\n";
	const proposed = original.replace("Compare the current status.", "Read the disposition the job recorded.");
	const put = (file: string, s: string) => writeFileSync(join(project, file), s);
	const review = (stage: string, ...args: string[]) => gate(stage, manifest, "--author", "claude", "--stale-ok", ...args);
	const cfg = { ...settings, plansDir: "proposals", hooks: {}, precheck: { steps: [{ name: "file", run: "test -f job.ts" }] },
		decision: { ...settings.decision, by: { command: ["sh", "-c", `cat >/dev/null; echo '{"action":"recheck","reason":"have both reviewers check the wording"}'`] } } };
	git("init", "-q", "-b", "main");
	put("shepherd.config.json", JSON.stringify(cfg)); put("job.ts", "export const check = true;\n");
	git("add", "."); git("commit", "-qm", "base"); git("checkout", "-qb", "change");
	mkdirSync(join(project, ".shepherd/tmp"), { recursive: true }); mkdirSync(join(project, "proposals"));
	put(plan, original); put(manifest, "Review the plan."); seat("a", PLAN_PASS); seat("b", PLAN_PASS);
	expect(review("plan").status).toBe(0); expect(gate("proceed").status).toBe(0); git("add", plan);
	const finding = FAIL.replace("greet() drops the name it is given, a.ts:1", "The readback counts a skipped job, proposals/result.md:5")
		.replace("one name", "job reports skipped with nothing to resume")
		.replace("greeting", "Plan wording at proposals/result.md:5")
		.replace('"before":"hello","expected":"hello Ada"', '"before":"counted","expected":"missed"');
	seat("a", finding); seat("b", finding);
	expect(review("diff").status).toBe(0);
	const packet = JSON.parse(gate("decide", "diff").out);
	packet.previous = "The draft cites the recorded event.";
	for (const item of Object.values(packet.findings) as any[]) {
		Object.assign(item, { kind: "repair", evidence: "Compared draft to recorded event", next: "Apply the draft" });
		item.checks.reference = "read proposed.md alongside the maintained rule";
		item.checks.original.observed = "The proposed wording names the recorded disposition.";
		item.checks.neighbor = { input: "skipped job", expected: "missed", observed: "This job has no recorded disposition." };
	}
	put(proof, JSON.stringify(packet)); put(draft, proposed);
	const decide = () => gate("decide", "diff", proof, "--plan-text", draft, "--stale-ok");
	expect(decide().status).toBe(2); // A typed observation cannot replace a control result.
	const cases = [
		{ state: "skipped", switchOn: true, saved: "nothing_to_resume" },
		{ state: "completed", switchOn: false, saved: "paused" },
		{ state: "completed", switchOn: true, saved: "paused" },
	];
	const good = cases.map(c => c.state === "completed" && c.switchOn ? c.saved : "missed");
	expect(good).toEqual(["missed", "missed", "paused"]);
	for (const item of Object.values(packet.findings) as any[]) {
		item.checks.original.result = { file: "control.json", path: ["0"] };
		item.checks.neighbor = { input: "completed with the switch off", expected: "missed", result: { file: "control.json", path: ["1"] } };
	}
	put(proof, JSON.stringify(packet));
	put(".shepherd/tmp/control.json", JSON.stringify(["counted", "missed", "paused"]));
	expect(decide().status).toBe(2);
	put(".shepherd/tmp/control.json", JSON.stringify(["missed", "paused", "paused"]));
	expect(decide().status).toBe(2);
	put(".shepherd/tmp/control.json", JSON.stringify(good));
	put(draft, proposed.replace("finished work", "any work")); expect(decide().status).toBe(2);
	put(draft, proposed);
	const bought = decide(); expect(bought.out).toContain("recheck:"); expect(bought.status).toBe(0);
	put(plan, proposed); git("add", plan);
	expect(gate("pr-exception", "Open the PR with the one wording edit").status).toBe(0);
	const pending = gate("record"); expect(pending.status).not.toBe(0); expect(pending.out).toContain("PR-only owner exception:");
	expect(review("diff", "--cap-decision", "1").status).toBe(2);
	put("job.ts", "export const check = false;\n"); git("add", "job.ts");
	expect(review("diff", "--delta", "--cap-decision", "1").status).toBe(2);
	git("restore", "--source=HEAD", "--staged", "--worktree", "job.ts");
	seat("a", PASS); seat("b", PASS);
	const checks = saveChecks(project, gate("cases", "diff").out, "inspection", plan + ":5", good[0], "completed with the switch off", good[1]);
	const repaired = review("diff", "--delta", "--cap-decision", "1", "--cases", checks); expect(repaired.status, repaired.out).toBe(0);
	const prompt = readFileSync(join(project, ".git/shepherd/diff-2-prompt.md"), "utf8");
	expect(prompt).toContain("Focused wording recheck.");
	expect(prompt).not.toContain("Read the job's saved paused disposition.");
	expect(run(shepherd, "precheck").status).toBe(0);
	const result = gate("record"); expect(result.status, result.out).toBe(0); expect(result.out).toContain("Approved: diff run 2");
	expect(gate("clock", "gh-80-wording", "answered", "93").status).toBe(2);
}, 120_000);
