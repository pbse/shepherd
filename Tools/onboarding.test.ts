import { expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const skill = join(import.meta.dir, "..");
function project() {
	const sandbox = mkdtempSync(join(tmpdir(), "shepherd-team-"));
	const root = join(sandbox, "repo");
	mkdirSync(root);
	const home = join(sandbox, "profile");
	const install = join(sandbox, "skill");
	for (const file of ["bin", "Tools", "shepherd.defaults.json", "SKILL.md", "install.sh"]) cpSync(join(skill, file), join(install, file), { recursive: true });
	const bin = join(sandbox, "bin");
	mkdirSync(bin);
	for (const cmd of ["git", "sh", "dirname", "readlink", "mkdir", "ln", "node", "bun"]) {
		const executable = Bun.which(cmd);
		if (executable) symlinkSync(executable, join(bin, cmd));
	}
	const env = { ...process.env, HOME: join(sandbox, "user"), PATH: bin, SHEPHERD_HOME: home, SHEPHERD_BIN_DIR: join(sandbox, "user/bin"), LINEAR_API_KEY: "", TYPESAFE_API_KEY: "", OPENAI_API_KEY: "" };
	const run = (cmd: string, ...args: string[]) => {
		const r = spawnSync(cmd, args, { cwd: root, env, encoding: "utf8" });
		return { code: r.status, out: r.stdout + r.stderr };
	};
	const cli = (...args: string[]) => run(join(install, "bin/shepherd"), ...args);
	const executable = (name: string, script: string) => {
		writeFileSync(join(bin, name), "#!/bin/sh\n" + script);
		chmodSync(join(bin, name), 0o755);
	};
	executable("claude", "exit 0");
	executable("codex", "exit 0");
	const commit = () => {
		expect(run("git", "add", "-A", "--", "shepherd.config.json").code).toBe(0);
		expect(run("git", "-c", "user.name=Test", "-c", "user.email=test@example.org", "commit", "-qm", "setup").code).toBe(0);
	};
	expect(run("git", "init", "-qb", "main").code).toBe(0);
	expect(run("git", "-c", "user.name=Test", "-c", "user.email=test@example.org", "commit", "--allow-empty", "-qm", "base").code).toBe(0);
	return { root, home, run, cli, commit, executable, env, install };
}

it("installs into an empty home and keeps team requirements after machine setup", () => {
	const p = project();
	expect(p.run("sh", join(p.install, "install.sh"), "--decider", "owner", "--tracker", "github", "--accept-reviewers").code).toBe(0);
	expect(existsSync(join(p.env.HOME, ".agents/skills/shepherd/SKILL.md"))).toBe(true);
	expect(existsSync(join(p.env.HOME, ".claude/skills/Shepherd/SKILL.md"))).toBe(true);
	expect(p.run("sh", join(p.install, "install.sh"), "--decider", "owner", "--tracker", "github", "--accept-reviewers").code).toBe(0);
	expect(p.cli("init").code).toBe(0);
	expect(JSON.parse(p.cli("gate", "settings").out).plan.count).toBe(1);
	writeFileSync(join(p.root, "shepherd.config.json"), JSON.stringify({ decision: { by: { command: ["team-decider"] } } }));
	p.commit();
	const team = JSON.parse(p.cli("gate", "settings").out);
	expect(team.plan.count).toBe(2);
	expect(team.plan.seats.gemini).toBeDefined();
	expect(team.decision.by.command).toEqual(["team-decider"]);
	writeFileSync(join(p.home, "config.json"), '{"plan":{"bar":39}}');
	expect(JSON.parse(p.cli("gate", "settings").out).plan.bar).toBe(39);
	expect(p.cli("init", "--force").out).toContain("configured decision program");
	p.executable("team-decider", "exit 91");
	writeFileSync(join(p.root, ".env"), "LINEAR_API_KEY=fixture-only\n");
	expect(p.cli("init", "--force").code).toBe(0);
	expect(readFileSync(join(p.home, "config.json"), "utf8")).toContain("39");
});

it("discovers machine credentials during installation and uses them for doctor", () => {
	const p = project();
	mkdirSync(p.home, { recursive: true });
	writeFileSync(join(p.home, ".env"), "TYPESAFE_API_KEY=fixture-decision\nLINEAR_API_KEY=fixture-tracker\n");
	const result = p.run("sh", join(p.install, "install.sh"), "--accept-reviewers");
	expect(result.code).toBe(0);
	const machine = readFileSync(join(p.home, "machine.json"), "utf8");
	expect(machine + result.out).not.toContain("fixture-");
	expect(JSON.parse(p.cli("gate", "settings").out).decision.by).toBe("jev-1.13.0");
	expect(p.cli("doctor", "--author", "codex").out).toMatch(/ok +decider jev-.* credential configured/);
	expect(p.cli("doctor", "--author", "codex").out).toMatch(/ok +tracker: Linear/);
	expect(p.run("sh", join(p.install, "install.sh")).code).toBe(0);
	expect(readFileSync(join(p.home, "machine.json"), "utf8")).toBe(machine);
});

it("leaves an unattended choice unresolved and accepts an explicit custom decider on retry", () => {
	const p = project();
	const first = p.run("sh", join(p.install, "install.sh"));
	expect(first.code).toBe(2);
	expect(first.out).toContain("--decider");
	expect(existsSync(join(p.home, "machine.json"))).toBe(false);
	p.executable("team-choice", "exit 91");
	expect(p.cli("init", "--decider-command", "team-choice", "--tracker", "github", "--accept-reviewers").code).toBe(0);
	expect(JSON.parse(p.cli("gate", "settings").out).decision.by).toEqual({ command: ["team-choice"] });
});

it("keeps a team's chosen service and discovers its credentials even on first install", () => {
	const p = project();
	writeFileSync(join(p.root, "shepherd.config.json"), "{}");
	p.commit();
	const install = () => p.run("sh", join(p.install, "install.sh"));
	expect(install().out).toContain("Set TYPESAFE_API_KEY");
	writeFileSync(join(p.root, ".env"), "TYPESAFE_API_KEY=fixture-decision\nLINEAR_API_KEY=fixture-tracker\n");
	expect(install().code).toBe(0);
	expect(existsSync(join(p.home, "machine.json"))).toBe(false);
});

it("requires consent for fewer reviewers and can repair a broken machine profile", () => {
	const p = project();
	mkdirSync(p.home, { recursive: true });
	const file = join(p.home, "machine.json");
	writeFileSync(file, "broken");
	const args = ["init", "--force", "--decider", "owner", "--tracker", "github"];
	expect(p.cli(...args).out).toContain("--accept-reviewers");
	expect(readFileSync(file, "utf8")).toBe("broken");
	expect(p.cli(...args, "--accept-reviewers").code).toBe(0);
	expect(JSON.parse(readFileSync(file, "utf8")).plan.count).toBe(1);
});

it("asks when provider keys or trackers give several choices", () => {
	const p = project();
	p.env.OPENAI_API_KEY = "fixture-openai";
	p.env.TYPESAFE_API_KEY = "fixture-jev";
	p.env.LINEAR_API_KEY = "fixture-linear";
	p.executable("gh", 'test "$1" = repo && echo true');
	expect(p.cli("init").out).toContain("Who should decide");
	expect(p.cli("init", "--decider", "gpt-example").out).toContain("Where do you keep tickets?");
	expect(existsSync(join(p.home, "machine.json"))).toBe(false);
	expect(p.cli("init", "--decider", "gpt-example", "--tracker", "github", "--accept-reviewers").code).toBe(0);
	expect(JSON.parse(p.cli("gate", "settings").out).decision.by).toBe("gpt-example");
});

it("resolves a supplied env file from the directory where the installer was called", () => {
	const p = project();
	const subdir = join(p.root, "service");
	mkdirSync(subdir);
	writeFileSync(join(subdir, "decision.env"), "TYPESAFE_API_KEY=private-fixture\n");
	const result = p.run("sh", "-c", 'cd service && exec sh "$1" --decider jev --key-file decision.env --tracker github --accept-reviewers', "sh", join(p.install, "install.sh"));
	expect(result.code).toBe(0);
	expect(result.out).not.toContain("private-fixture");
	const settings = JSON.parse(p.cli("gate", "settings").out);
	expect(readFileSync(settings.decision.keyFile, "utf8")).toBe("TYPESAFE_API_KEY=private-fixture\n");
	expect(p.cli("doctor", "--author", "codex").out).toMatch(/ok +decider jev-.* credential configured/);
});

it("runs ordered team skills from the base and resumes at the next unfinished skill", () => {
	const p = project();
	for (const name of ["first", "second"]) {
		mkdirSync(join(p.root, name));
		writeFileSync(join(p.root, name, "SKILL.md"), "Check the expected greeting for " + name + ".");
	}
	p.run("git", "add", "first", "second");
	const hooks = { pickup: ["first/SKILL.md", "second/SKILL.md"], plan: ["first/SKILL.md"], diff: ["second/SKILL.md"], ci: ["first/SKILL.md"], merge: ["second/SKILL.md"] };
	writeFileSync(join(p.root, "shepherd.config.json"), JSON.stringify({ hooks }));
	p.commit();
	p.run("git", "switch", "-qc", "feature");
	writeFileSync(join(p.root, "first/SKILL.md"), "Instructions from the unreviewed branch.");
	const hook = (stage: string, ...args: string[]) => p.cli("gate", "hook", stage, ...args);
	const first = JSON.parse(hook("pickup").out);
	expect(first.instructions).toContain("expected greeting for first");
	expect(first.skill).toBe("first/SKILL.md");
	expect(hook("pickup", "--done", first.token, "Read the first greeting").code).toBe(0);
	const second = JSON.parse(hook("pickup").out);
	expect(second.skill).toBe("second/SKILL.md");
	expect(hook("pickup", "--done", first.token, "Old result").code).toBe(2);
	expect(JSON.parse(hook("pickup").out).token).toBe(second.token);
	expect(hook("pickup", "--done", second.token, "Read the second greeting").code).toBe(0);
	expect(JSON.parse(hook("pickup").out).done).toBe(true);
	const plan = JSON.parse(hook("plan").out);
	expect(hook("plan", "--done", plan.token, "Checked the plan").code).toBe(0);
	writeFileSync(join(p.root, "change.txt"), "Changed the plan input");
	expect(JSON.parse(hook("plan").out).token).not.toBe(plan.token);
	expect(p.cli("gate", "plan", "change.txt", "--author", "codex").out).toContain("gate hook plan");
	p.run("git", "add", "change.txt", "first/SKILL.md");
	p.run("git", "-c", "user.name=Test", "-c", "user.email=test@example.org", "commit", "-qm", "reviewed change");
	p.executable("gh", 'printf \'{"state":"OPEN","baseRefName":"main","labels":[],"headRefOid":"%s"}\' "$(git rev-parse HEAD)"');
	expect(hook("ci", "--pr", "1").out).toContain("no plan decision");
	expect(hook("merge", "--pr", "1").out).toContain("no plan decision");
}, 30_000);

it("reports missing hosting, checks and a missing command decider without calling a reviewer", () => {
	const p = project();
	p.executable("gh", 'test "$1" = auth');
	writeFileSync(join(p.root, "shepherd.config.json"), JSON.stringify({ decision: { by: { command: ["team-decider"] } }, simplify: null, tracker: { kind: "github" } }));
	p.commit();
	const doctor = p.cli("doctor");
	expect(doctor.code).toBe(1);
	expect(doctor.out).toMatch(/FAIL.*GitHub repository/);
	expect(doctor.out).toMatch(/FAIL.*team-decider/);
	expect(doctor.out).toMatch(/FAIL.*precheck/);
	expect(p.cli("precheck").out).toContain("configure precheck");
});

it("finds the Jev credential file outside the repository and reports when it is missing", () => {
	const p = project();
	expect(p.cli("init", "--decider", "owner", "--tracker", "github", "--accept-reviewers").code).toBe(0);
	const keyFile = join(p.home, "test credentials.env");
	writeFileSync(join(p.home, "config.json"), JSON.stringify({ decision: { by: "jev-1.13.0", keyFile } }));
	const doctor = () => p.cli("doctor", "--author", "codex").out;
	writeFileSync(join(p.home, ".env"), "TYPESAFE_API_KEY=another-fixture\n");
	expect(doctor()).toMatch(/FAIL +decider jev-1\.13\.0 credential configured/);
	writeFileSync(keyFile, "TYPESAFE_API_KEY=fixture-only\n");
	const ready = doctor();
	expect(ready).toMatch(/ok +decider jev-1\.13\.0 credential configured/);
	expect(ready).not.toContain("fixture-only");
});

it("uses the team's package manager and refuses to infer checks from an empty test or unrelated history", () => {
	const p = project();
	const pkg = join(p.root, "package.json");
	writeFileSync(pkg, JSON.stringify({ packageManager: "pnpm@10.0.0", scripts: { test: "node --test" } }));
	p.run("git", "add", "package.json");
	writeFileSync(join(p.root, "shepherd.config.json"), "{}");
	p.commit();
	expect(JSON.parse(p.cli("gate", "settings").out).precheck.steps[0].run).toBe("pnpm run test");
	expect(p.cli("doctor").out).toMatch(/FAIL.*pnpm run test/);
	writeFileSync(pkg, JSON.stringify({ scripts: { test: "  " } }));
	p.run("git", "-c", "user.name=Test", "-c", "user.email=test@example.org", "commit", "-qam", "empty test");
	expect(p.cli("precheck").code).toBe(2);
	p.run("git", "switch", "--orphan", "unrelated");
	p.run("git", "-c", "user.name=Test", "-c", "user.email=test@example.org", "commit", "--allow-empty", "-qm", "new history");
	expect(p.cli("gate", "settings").out).toContain("cannot find a shared commit");
});

it("allows a CI-only team to open a reviewed PR and requires a passing hosted check before merge", () => {
	const p = project();
	const seat = { family: "team", runner: "command", model: "checker", effort: "high", minutes: 1, command: ["check-review"] };
	const stage = { count: 1, seats: { gemini: null, codex: null, claude: null, team: seat } };
	const settings = { plan: stage, diff: stage, simplify: null, decision: { by: "owner" }, tracker: { kind: "github" },
		precheck: { ciOnly: true }, merge: { command: "echo {sha} > .git/fixture-merged" } };
	writeFileSync(join(p.root, "shepherd.config.json"), JSON.stringify(settings));
	p.commit();
	p.run("git", "switch", "-qc", "change");
	p.executable("gh", `case "$1:$2" in
auth:status) exit 0 ;;
repo:view) echo '{"nameWithOwner":"example/demo","hasIssuesEnabled":true}' ;;
pr:checks) while read -r line; do echo "$line"; done <.git/checks ;;
pr:view) if [ "$5" = headRefOid ]; then git rev-parse HEAD; else printf '{"state":"OPEN","isDraft":false,"baseRefName":"main","headRefOid":"%s","labels":[]}' "$(git rev-parse HEAD)"; fi ;;
*) exit 1 ;;
esac`);
	p.executable("check-review", "printf '%s\\n' 'Could not verify: none' 'SCORES: Correctness 10, Blast radius 10, Delivery effort and reuse 10, Proof of outcome 10' 'BLOCKING: 0' 'VERDICT: PASS'");
	expect(p.cli("doctor", "--author", "codex").code).toBe(0);
	mkdirSync(join(p.root, "docs/plans"), { recursive: true });
	writeFileSync(join(p.root, "docs/plans/change.md"), "# Plan\n## Acceptance criteria\n1. Print hello.\n");
	const gate = (...args: string[]) => p.cli("gate", ...args);
	expect(gate("plan", "docs/plans/change.md", "--author", "codex").code).toBe(0);
	expect(gate("proceed").code).toBe(0);
	writeFileSync(join(p.root, "greeting"), "hello\n");
	p.run("git", "add", "docs/plans/change.md", "greeting");
	expect(gate("diff", "docs/plans/change.md", "--author", "codex").code).toBe(0);
	expect(p.cli("precheck").out).toContain("CI only");
	expect(gate("record").out).toContain("passing head check required");
	p.run("git", "-c", "user.name=Test", "-c", "user.email=test@example.org", "commit", "-qm", "greet");
	const head = p.run("git", "rev-parse", "HEAD").out.trim();
	const merge = (checks: object[]) => {
		writeFileSync(join(p.root, ".git/checks"), JSON.stringify(checks) + "\n");
		return gate("merge", "1", "--head", head, "--approved", "fixture approval");
	};
	expect(merge([]).out).toContain("at least one passing hosted check");
	expect(merge([{ name: "unit", bucket: "skipping" }]).code).toBe(2);
	expect(existsSync(join(p.root, ".git/fixture-merged"))).toBe(false);
	expect(merge([{ name: "unit", bucket: "pass" }]).code).toBe(0);
	expect(readFileSync(join(p.root, ".git/fixture-merged"), "utf8").trim()).toBe(head);
}, 60_000);
