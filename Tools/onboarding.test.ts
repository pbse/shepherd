import { expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { loadSettings, expectedSeats } from "./roster.ts";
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
	p.run("git", "remote", "add", "origin", "https://github.com/example/demo.git");
	p.run("git", "update-ref", "refs/remotes/origin/main", "HEAD");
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
	writeFileSync(join(p.root, "shepherd.config.json"), JSON.stringify({ hooks, github: { repository: "example/demo" } }));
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

it("says how to record the remote's default branch when the base cannot be found", () => {
	const p = project();
	p.run("git", "branch", "-m", "develop");
	writeFileSync(join(p.root, "shepherd.config.json"), JSON.stringify({ base: "develop" }));
	p.commit();
	p.run("git", "remote", "add", "origin", p.root);
	p.run("git", "update-ref", "refs/remotes/origin/develop", "HEAD");
	// Nothing records the remote's default branch, so the team file that names the base cannot be read yet.
	const refused = p.cli("gate", "settings").out;
	expect(refused).toContain("the base branch origin/main does not exist here");
	expect(refused).toContain("git remote set-head origin -a");
	// A failed settings read is one line from every tool, never a stack trace.
	const tracker = p.cli("tracker", "issue", "1");
	expect(tracker.out).toContain("tracker: the base branch origin/main does not exist here");
	expect(tracker.out).not.toContain("    at ");
	p.run("git", "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/develop");
	expect(JSON.parse(p.cli("gate", "settings").out).baseRef).toBe("origin/develop");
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

it.each([true, false])("carries a reviewed change to its required CI or local proof (CI only: %s)", (ciOnly) => {
	const p = project();
	// The seat's own environment reaches its program.
	const seat = { family: "team", runner: "command", model: "checker", effort: "high", minutes: 1, command: ["check-review", "{stage}"], env: { REVIEW_MODE: "strict" } };
	const stage = { count: 1, seats: { gemini: null, codex: null, claude: null, team: seat } };
	const steady = { ...seat, family: "second", model: "steady", command: ["steady-review"] };
	writeFileSync(join(p.root, "review-rules.md"), "Verify the greeting.");
	p.run("git", "add", "review-rules.md");
	const settings = { github: { repository: "example/demo" }, plan: stage, diff: { count: 2, seats: { ...stage.seats, steady } }, simplify: null, decision: { by: "owner" }, tracker: { kind: "github" },
		precheck: ciOnly ? { ciOnly: true } : { steps: [{ name: "lint", run: ":" }], tests: { run: "sh -c 'test ! -f .git/unit-red'", select: "git diff --name-only {base} {candidate} -- greeting", report: "none", msPerFile: 1, first: [] } }, merge: { command: 'test "$GH_REPO" = example/demo && echo {sha} > .git/fixture-merged' } };
	writeFileSync(join(p.root, "shepherd.config.json"), JSON.stringify(settings));
	p.commit();
	p.run("git", "switch", "-qc", "change");
	Object.assign(p.env, { GH_REPO: "wrong/fork" });
	p.executable("gh", `case "$1:$2" in
auth:status) exit 0 ;;
repo:view) test "$3" = example/demo || exit 2; echo '{"nameWithOwner":"example/demo","hasIssuesEnabled":true}' ;;
pr:checks) test "$GH_REPO" = example/demo || exit 2; while read -r line; do echo "$line"; done <.git/checks ;;
pr:view) test "$GH_REPO" = example/demo || exit 2; if [ "$5" = headRefOid ]; then git rev-parse HEAD; else printf '{"state":"OPEN","isDraft":false,"baseRefName":"main","headRefOid":"%s","labels":[]}' "$(git rev-parse HEAD)"; fi ;;
*) exit 1 ;;
esac`);
	const passingReview = '[ "$REVIEW_MODE" = strict ] || exit 9\necho "Reviewed input: $1"\n' + "printf '%s\\n' 'Could not verify: none' 'SCORES: Correctness 10, Blast radius 10, Delivery effort and reuse 10, Proof of outcome 9' 'BLOCKING: 0' 'VERDICT: PASS'";
	p.executable("steady-review", 'echo ran >> .git/steady-calls\n' + passingReview.replace("$1", "diff"));
	p.executable("check-review", passingReview);
	expect(p.cli("doctor", "--author", "codex").code).toBe(0);
	mkdirSync(join(p.root, "docs/plans"), { recursive: true });
	writeFileSync(join(p.root, "docs/plans/change.md"), "# Plan\n## Acceptance criteria\n1. Print hello.\n");
	const gate = (...args: string[]) => p.cli("gate", ...args);
	expect(gate("plan", "docs/plans/change.md", "--author", "codex").code).toBe(0);
	expect(gate("proceed").code).toBe(0);
	writeFileSync(join(p.root, "greeting"), "hello\n");
	p.run("git", "add", "docs/plans/change.md", "greeting");
	mkdirSync(p.home, { recursive: true });
	writeFileSync(join(p.home, "config.json"), '{"rules":["MISSING.md"]}');
	expect(p.cli("doctor", "--author", "codex").code).toBe(1);
	writeFileSync(join(p.home, "config.json"), '{"rules":["review-rules.md"]}');
	expect(p.cli("doctor", "--author", "codex").code).toBe(0);
	expect(gate("diff", "docs/plans/change.md", "--author", "codex").out).toContain("different settings");
	writeFileSync(join(p.home, "config.json"), '{"plan":{"bar":40}}');
	expect(gate("diff", "docs/plans/change.md", "--author", "codex").code).toBe(2);
	writeFileSync(join(p.home, "config.json"), "{}");
	p.executable("check-review", passingReview.replace("Could not verify: none", "Could not verify: I could not access the repository or its diff."));
	let manifest = "docs/plans/change.md";
	const diff = () => gate("diff", manifest, "--author", "codex");
	expect(diff().code).toBe(1);
	expect(gate("record").code).not.toBe(0);
	p.executable("check-review", passingReview.replace("Could not verify: none", "Could not verify: optional: post-release observation"));
	if (!ciOnly) {
		manifest = ".git/expanded-manifest";
		writeFileSync(join(p.root, manifest), "Also inspect the greeting caller.");
	}
	const rerun = diff();
	expect(rerun.code).toBe(0);
	expect(readFileSync(join(p.root, ".git/steady-calls"), "utf8")).toBe(ciOnly ? "ran\n" : "ran\nran\n");
	expect(rerun.out.includes("reused")).toBe(ciOnly);
	expect(p.cli("precheck").code).toBe(0);
	expect(gate("record").code).toBe(0);
	p.run("git", "-c", "user.name=Test", "-c", "user.email=test@example.org", "commit", "-qm", "greet");
	const head = p.run("git", "rev-parse", "HEAD").out.trim();
	const merge = (checks: object[]) => {
		writeFileSync(join(p.root, ".git/checks"), JSON.stringify(checks) + "\n");
		return gate("merge", "1", "--head", head, "--approved", "fixture approval");
	};
	if (!ciOnly) {
		expect(merge([]).code).toBe(0);
		expect(p.cli("precheck").out).toContain("no unit files");
		expect(p.cli("precheck").code).toBe(0);
		expect(merge([]).code).toBe(0);
		writeFileSync(join(p.root, ".git/unit-red"), "1");
		expect(p.cli("precheck", "--full").code).toBe(1);
		p.cli("precheck");
		expect(merge([]).code).toBe(2);
		unlinkSync(join(p.root, ".git/unit-red"));
		expect(p.cli("precheck", "--full").code).toBe(0);
		expect(merge([]).code).toBe(0);
		expect(p.cli("precheck").code).toBe(0);
		expect(gate("record").code).toBe(0);
		expect(merge([]).code).toBe(0);
		return;
	}
	expect(merge([]).out).toContain("at least one passing hosted check");
	expect(merge([{ name: "unit", bucket: "skipping" }]).code).toBe(2);
	expect(existsSync(join(p.root, ".git/fixture-merged"))).toBe(false);
	expect(merge([{ name: "unit", bucket: "pass" }]).code).toBe(0);
	expect(readFileSync(join(p.root, ".git/fixture-merged"), "utf8").trim()).toBe(head);
}, 60_000);

it("handles help without running checks and remembers the desktop author", () => {
	const p = project();
	writeFileSync(join(p.root, "shepherd.config.json"), JSON.stringify({ precheck: { steps: [{ name: "marker", run: "echo ran > .git/marker" }] } }));
	p.commit();
	expect(p.cli("precheck", "--help").code).toBe(0);
	expect(existsSync(join(p.root, ".git/marker"))).toBe(false);
	expect(p.cli("precheck", "--typo").code).toBe(2);
	expect(existsSync(join(p.root, ".git/shepherd"))).toBe(false);
	const fresh = project();
	unlinkSync(join(fresh.env.PATH, "codex"));
	const options = ["--decider", "owner", "--tracker", "github", "--accept-reviewers"];
	expect(fresh.cli("init", "--author", "codex", ...options).code).toBe(0);
	expect(fresh.cli("gate", "roster").out).toContain("reviewing codex's work");
	expect(fresh.cli("init", "--author", "claude", ...options).code).toBe(2);
	expect(fresh.cli("gate", "roster").code).toBe(0);
});

it("seats agy on its own sign-in, on the models that sign-in lists, and on other credentials when the seat names them", () => {
	const p = project();
	symlinkSync(Bun.which("bash")!, join(p.env.PATH, "bash"));
	// One sign-in lists Carbon and a Claude model, the Vertex credentials list Argon, and a signed-out agy lists nothing.
	p.executable("agy", `case "$*" in *models) ;; *) exit 9 ;; esac
echo "Fetching available models..."
if [ -n "\${SIGNED_OUT:-}" ]; then echo "Error: Please sign in to view available models."
elif [ "\${AGY_ADC_AUTH:-}" = 1 ]; then [ "$1 $2" = '--settings {"modelProvider":""}' ] || exit 8; printf 'gemini-9-neon-high\\tN\\ngemini-9-argon-medium\\tA\\n'
else [ "$1" = models ] || exit 7; printf 'gemini-9-neon-high\\tN\\ngemini-9-carbon-medium\\tC\\nclaude-opus-9-high\\tO\\n'; fi`);
	writeFileSync(join(p.root, "shepherd.config.json"), JSON.stringify({ tracker: { kind: "github" }, decision: { by: "owner" }, simplify: null }));
	p.commit();
	mkdirSync(p.home, { recursive: true });
	const roster = (gemini: object, author = "codex") => {
		writeFileSync(join(p.home, "config.json"), JSON.stringify({ plan: { seats: { gemini } }, diff: { seats: { gemini } } }));
		return p.cli("gate", "roster", "--author", author);
	};
	// The shipped fallback is not on this sign-in's list: the seat still runs, without it, and says so.
	const own = roster({});
	expect(own.out).toMatch(/plan +gemini +agy +gemini-9-neon-high high, 15m; no fallback \(agy lists neither gemini-\*-argon-medium nor gemini-\*-argon\)/);
	expect(own.code).toBe(0);
	expect(roster({ fallback: { model: "gemini-*-carbon" } }).out).toMatch(/gemini-9-neon-high high, 15m; fallback gemini-9-carbon-medium medium/);
	// The seat's env selects other credentials, for the list as for the review.
	const vertex = roster({ env: { AGY_ADC_AUTH: "1", AGY_REVIEW_SETTINGS: '{"modelProvider":""}' } });
	expect(vertex.out).toMatch(/gemini-9-neon-high high, 15m; fallback gemini-9-argon-medium medium/);
	// Any model agy lists can sit, in its own family.
	expect(roster({ model: "claude-opus-*", fallback: null }).out).toMatch(/plan +gemini +agy +claude-opus-9-high high/);
	expect(roster({ model: "claude-opus-*", fallback: null }, "claude").out).toContain("needs 2 reviewers outside the anthropic family");
	const signedOut = roster({ env: { SIGNED_OUT: "1" } });
	expect(signedOut.out).toContain("REFUSED plan.gemini: agy listed no models (Error: Please sign in to view available models.); sign in to agy");
	expect(signedOut.code).toBe(2);
});

it("lets a consumer define a seat with any program: its own model list, a pattern and a fallback", () => {
	const p = project();
	// A stand-in for whatever CLI reaches the model: it lists its models, and its newest model gives no answer.
	p.executable("my-cli", `[ "$PROFILE" = review ] || exit 5
case "$1" in
models) printf 'gem-2-pro\\tGem 2 Pro\\ngem-3-pro\\tGem 3 Pro\\ngem-3-flash\\tGem 3 Flash\\n' ;;
gem-3-pro) echo "quota exceeded" >&2; exit 3 ;;
gem-3-flash) printf '%s\\n' "Reviewed input: $2" 'Could not verify: none' 'SCORES: Correctness 10, Blast radius 10, Delivery effort and reuse 10, Proof of outcome 10' 'BLOCKING: 0' 'VERDICT: PASS' ;;
*) exit 4 ;;
esac`);
	const mine = (more: object) => ({ family: "google", runner: "command", model: "gem-*-pro", effort: "high", minutes: 1, command: ["my-cli", "{model}", "{stage}"], env: { PROFILE: "review" }, ...more });
	const stage = (seat: object) => ({ count: 1, seats: { gemini: null, codex: null, claude: null, mine: seat } });
	const settings = (seat: object) => {
		mkdirSync(p.home, { recursive: true });
		writeFileSync(join(p.home, "config.json"), JSON.stringify({ plan: stage(seat), diff: stage(seat) }));
	};
	writeFileSync(join(p.root, "shepherd.config.json"), JSON.stringify({ tracker: { kind: "github" }, decision: { by: "owner" }, simplify: null }));
	p.commit();
	p.run("git", "switch", "-qc", "change");
	// A pattern has nothing to resolve against until the seat says how to list its models.
	settings(mine({}));
	expect(p.cli("gate", "roster", "--author", "claude").out).toContain('REFUSED plan.mine: gem-*-pro is a pattern, and this seat has no "models" command');
	settings(mine({ models: ["my-cli", "models"], fallback: { model: "gem-*-flash" } }));
	expect(p.cli("gate", "roster", "--author", "claude").out).toMatch(/plan +mine +command +gem-3-pro high, 1m; fallback gem-3-flash high, 1m/);
	// An unlisted fallback is named and left out; an unlisted model is refused.
	settings(mine({ models: ["my-cli", "models"], fallback: { model: "gem-*-nano" } }));
	expect(p.cli("gate", "roster", "--author", "claude").out).toContain("no fallback (the seat's models command lists no gem-*-nano)");
	settings(mine({ model: "gem-*-ultra", models: ["my-cli", "models"] }));
	expect(p.cli("gate", "roster", "--author", "claude").code).toBe(2);
	// The round: the first model gives no review, and the fallback's review is the seat's answer.
	settings(mine({ models: ["my-cli", "models"], fallback: { model: "gem-*-flash" } }));
	mkdirSync(join(p.root, "docs/plans"), { recursive: true });
	writeFileSync(join(p.root, "docs/plans/change.md"), "# Plan\n## Acceptance criteria\n1. Print hello.\n");
	const round = p.cli("gate", "plan", "docs/plans/change.md", "--author", "claude");
	expect(round.out).toMatch(/mine +gem-3-pro \(requested, via my-cli\) high +FAILED \(exit 3\)/);
	expect(round.out).toMatch(/mine +gem-3-flash \(requested, via my-cli\) high +PASS 40\/40/);
	expect(round.code).toBe(0);
	expect(p.cli("gate", "proceed").out).toContain("Plan: pass run 1 (mine 40/40)");
});

it("defines reviewer seats at setup: as words, as JSON, added later, and in the personal file over a team's", () => {
	const p = project();
	p.executable("my-cli", `case "$1" in models) printf 'llama-7\\nllama-small\\n' ;; *) echo ok ;; esac`);
	const words = `name=gemini family=google model=gem-3-pro command="my-cli --model {model} --note 'a b' {promptFile}"`;
	const machine = () => JSON.parse(readFileSync(join(p.home, "machine.json"), "utf8"));
	const roster = () => p.cli("gate", "roster", "--author", "claude").out;
	// First setup: the shipped gemini seat is reached by this program instead, and nothing of agy's is left on it.
	expect(p.cli("init", "--author", "claude", "--decider", "owner", "--tracker", "github", "--seat", words).out).toContain("Reviewer seats: gemini (plan, diff)");
	expect(machine().plan.seats.gemini).toEqual({ family: "google", model: "gem-3-pro", command: ["my-cli", "--model", "{model}", "--note", "a b", "{promptFile}"], runner: "command", fallback: null });
	expect(machine().plan.count).toBeUndefined();
	expect(roster()).toMatch(/plan +gemini +command +gem-3-pro high, 15m\n/);
	// Added later, with nothing else said: the decider and the tracker stay, and the new seat goes first at the plan only.
	const deep = { name: "deep", stages: ["plan"], first: true, family: "meta", model: "llama-*", command: ["my-cli", "{model}"], models: ["my-cli", "models"], fallback: { model: "llama-small" }, env: { PROFILE: "review" } };
	expect(p.cli("init", "--seat", JSON.stringify(deep)).code).toBe(0);
	expect(machine()).toMatchObject({ decision: { by: "owner" }, tracker: { kind: "github" }, plan: { order: ["deep", "gemini", "codex", "claude"] } });
	expect(machine().plan.seats.deep).toMatchObject({ effort: "high", minutes: 20, runner: "command", models: ["my-cli", "models"] });
	expect(machine().diff.seats.deep).toBeUndefined();
	expect(machine().diff.seats.gemini.runner).toBe("command");
	expect(roster()).toMatch(/plan +deep +command +llama-7 high, 20m; fallback llama-small high, 20m\nplan +gemini +command +gem-3-pro/);
	// The same seat from a file.
	writeFileSync(join(p.root, "seat.json"), JSON.stringify([{ ...deep, name: "filed", first: false }]));
	expect(p.cli("init", "--seat", "seat.json").out).toContain("Reviewer seats: filed (plan)");
	expect(Object.keys(machine().plan.seats)).toEqual(["gemini", "deep", "filed"]);
	// A mistake is named, and the profile stays as it was.
	const saved = readFileSync(join(p.home, "machine.json"), "utf8");
	expect(p.cli("init", "--seat", 'name=x family=f model=m command="no-such-cli {model}"').out).toContain("plan.seats.x: no-such-cli is not installed");
	expect(p.cli("init", "--seat", 'name=x family=f model=m-* command="my-cli {model}"').out).toContain('has no "models" command');
	expect(p.cli("init", "--seat", 'name=x model=m command="my-cli {model}"').out).toContain("plan.seats.x.family: missing");
	expect(p.cli("init", "--seat", "name=x model=m colour=red").out).toContain("unknown field colour");
	expect(p.cli("init", "--seat", "nowhere.json").out).toContain("nowhere.json is none of them");
	expect(p.cli("init", "--personal").out).toContain("give at least one");
	expect(readFileSync(join(p.home, "machine.json"), "utf8")).toBe(saved);
	// A team file decides its reviewers: the owner's own seat goes in the personal file, which applies over it.
	writeFileSync(join(p.root, "shepherd.config.json"), JSON.stringify({ decision: { by: "owner" }, tracker: { kind: "github" }, simplify: null }));
	p.commit();
	expect(p.cli("init", "--seat", words).out).toContain("Add --personal");
	expect(existsSync(join(p.home, "config.json"))).toBe(false);
	expect(p.cli("init", "--personal", "--seat", words).out).toContain("config.json. It applies in every repository");
	expect(JSON.parse(p.cli("gate", "settings").out).plan.seats.gemini).toMatchObject({ runner: "command", command: ["my-cli", "--model", "{model}", "--note", "a b", "{promptFile}"] });
	expect(roster()).toMatch(/plan +gemini +command +gem-3-pro high, 15m\n/);
	// A personal seat that cannot run is refused, and the file is put back.
	const personal = readFileSync(join(p.home, "config.json"), "utf8");
	expect(p.cli("init", "--personal", "--seat", 'name=codex family=openai model=m command="no-such-cli {model}"').out).toContain("no-such-cli is not installed");
	expect(readFileSync(join(p.home, "config.json"), "utf8")).toBe(personal);
});

it("resolves an SSH host alias to the real GitHub host", () => {
	const p = project();
	// A second account's alias, an enterprise alias over an ssh:// URL, and a name the SSH configuration does not know.
	p.executable("ssh", `echo "$*" >>"$SHEPHERD_HOME/ssh-calls"
for a; do d=$a; done
case "$d" in
git@github-work) echo "hostname github.com" ;;
git@ghe) echo "hostname git.corp.example" ;;
*) echo "hostname elsewhere" ;;
esac`);
	p.run("git", "remote", "add", "origin", "git@github-work:acme/app.git");
	p.run("git", "remote", "add", "corp", "ssh://git@ghe:2222/acme/app.git");
	p.run("git", "remote", "add", "other", "git@elsewhere:acme/app.git");
	writeFileSync(join(p.root, "shepherd.config.json"), JSON.stringify({ tracker: { kind: "github" } }));
	p.commit();
	p.run("git", "update-ref", "refs/remotes/origin/main", "HEAD");
	const hosting = (pushRemote: string) => {
		mkdirSync(p.home, { recursive: true });
		writeFileSync(join(p.home, "config.json"), JSON.stringify({ github: { pushRemote } }));
		return JSON.parse(p.cli("gate", "hosting").out);
	};
	expect(hosting("origin")).toMatchObject({ repository: "acme/app", issueRepository: "acme/app", pushRepository: "acme/app" });
	expect(hosting("corp").pushRepository).toBe("git.corp.example/acme/app");
	expect(hosting("other").pushRepository).toBe("elsewhere/acme/app");
	// gh is sent to github.com, where the alias alone would be taken for another host.
	p.executable("gh", `printf '{"number":7,"url":"https://%s/%s/issues/7","state":"OPEN","labels":[],"assignees":[],"comments":[]}' "$GH_HOST" "$GH_REPO"`);
	expect(JSON.parse(p.cli("tracker", "issue", "7").out).url).toBe("https://github.com/acme/app/issues/7");
	// A host that looks like an option is never handed to ssh: its name stays as the remote has it.
	p.run("git", "remote", "set-url", "other", "git@-oProxyCommand:acme/app.git");
	expect(hosting("other").pushRepository).toBe("-oproxycommand/acme/app");
	const calls = readFileSync(join(p.home, "ssh-calls"), "utf8");
	expect(calls).toContain("-G -p 2222 -- git@ghe");
	expect(calls).not.toContain("ProxyCommand");
});

it("reads an upstream issue when gh defaults to the fork", () => {
	const p = project();
	p.run("git", "remote", "add", "origin", "git@github.com:writer/demo.git");
	p.run("git", "remote", "add", "upstream", "https://github.com/team/demo.git");
	writeFileSync(join(p.root, "shepherd.config.json"), JSON.stringify({ remote: "upstream", tracker: { kind: "github" } }));
	p.commit();
	for (const name of ["origin", "upstream"]) p.run("git", "update-ref", "refs/remotes/" + name + "/main", "HEAD");
	Object.assign(p.env, { GH_REPO: "writer/demo" });
	p.executable("gh", `printf '{"number":42,"url":"https://github.com/%s/issues/42","state":"OPEN","labels":[],"assignees":[],"comments":[]}' "$GH_REPO"`);
	expect(JSON.parse(p.cli("tracker", "issue", "42").out).url).toBe("https://github.com/team/demo/issues/42");
	mkdirSync(p.home, { recursive: true });
	writeFileSync(join(p.home, "config.json"), JSON.stringify({ github: { issueRepository: "tracker/work", pushRemote: "origin" } }));
	expect(JSON.parse(p.cli("gate", "hosting").out)).toMatchObject({ repository: "team/demo", issueRepository: "tracker/work", pushRemote: "origin", pushRepository: "writer/demo" });
	expect(existsSync(join(p.root, ".git/shepherd"))).toBe(false);
	expect(JSON.parse(p.cli("tracker", "issue", "42").out).url).toBe("https://github.com/tracker/work/issues/42");
	writeFileSync(join(p.home, "config.json"), JSON.stringify({ github: { repository: "writer/demo" } }));
	expect(p.cli("tracker", "issue", "42").code).not.toBe(0);
});

it("can use both published reviewer examples for both authors", () => {
	for (const file of ["README.md", "docs/configuration.md"]) {
		const block = readFileSync(join(skill, file), "utf8").split(/\x60{3}jsonc?\n/).slice(1)
			.map(part => part.split("\x60\x60\x60")[0]).find(part => part.includes('"diff"') && part.includes('"count"'));
		const settings = loadSettings(JSON.parse(readFileSync(join(skill, "shepherd.defaults.json"), "utf8")), JSON.parse(block!));
		for (const author of ["claude", "codex"]) for (const stage of ["plan", "diff"] as const)
			expect(Array.isArray(expectedSeats(settings, stage, author))).toBe(true);
	}
});
