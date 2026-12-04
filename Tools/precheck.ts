#!/usr/bin/env bun
// Shepherd stage 4: on the staged tree, inside the time budget, run the repository's own checks (settings:
// precheck.steps) and its unit tests (settings: precheck.tests), the files most likely to fail first.
//   <skill>/bin/shepherd precheck                         (from the worktree root, after staging)
//   <skill>/bin/shepherd precheck --replay <test files>   (a base log, to stdout)
// Exit 0: nothing ran red. Exit 1: a step failed. Exit 2: refused or void.

import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { availableParallelism, loadavg } from "node:os";
import { basename, dirname, join, relative } from "node:path";
import { githubEnv, githubTargets } from "./github.ts";
import { HOME, ignoreTmp, loadConfig } from "./config.ts";
import { cleanStart, failingFiles, matcher, riskOrder } from "./roster.ts";

const GRACE_MS = 5_000;
const start = Date.now();

function refuse(why: string): never {
	console.error(`precheck: refused: ${why}`);
	process.exit(2);
}
function git(...args: string[]): string {
	const r = spawnSync("git", args, { encoding: "utf8" });
	if (r.status !== 0) refuse(`git ${args.join(" ")}: ${r.stderr.trim()}`);
	return r.stdout.replace(/\n$/, "");
}

// Bun would load .env into this process, and the steps would see values CI never sets.
if (process.versions.bun && !process.execArgv.includes("--no-env-file")) refuse("run it through bin/shepherd (or as `bun --no-env-file .../precheck.ts`), as CI loads no .env");
const args = process.argv.slice(2);
const full = args.length === 1 && args[0] === "--full";
const replay = args[0] === "--replay" && args.length > 1 && args.slice(1).every(path => !path.startsWith("--"));
if (args.length && !full && !replay) refuse("usage: shepherd precheck [--full | --replay FILE...]");
process.chdir(git("rev-parse", "--show-toplevel"));
const loaded = (() => {
	try {
		return loadConfig();
	} catch (error) {
		return refuse(error instanceof Error ? error.message : String(error));
	}
})();
ignoreTmp(loaded.config.tmpDir);
const dirty = () => git("status", "--porcelain").split("\n").filter((line) => line && line[1] !== " ").join("\n");
if (dirty()) refuse(`stage or remove these first, so the result is the reviewed tree's:\n${dirty()}`);
const { precheck: settings } = loaded.config;
const tests = settings.tests;
if (!settings.steps.length && !tests && !settings.ciOnly)
	refuse("configure precheck.steps or precheck.tests on the base branch, or set precheck.ciOnly to require a passing hosted check");
const BUDGET_MS = settings.budgetMinutes * 60_000;
// The environment every step runs in: this process's, with the settings' values over it; an empty value unsets one.
const env: NodeJS.ProcessEnv = { ...process.env, ...settings.env };
for (const [key, value] of Object.entries(settings.env)) if (value === "") delete env[key];
const quote = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;
const fill = (command: string, values: Record<string, string>) => command.replace(/\{(\w+)\}/g, (all, key) => values[key] ?? all);
const workers = Math.min(6, Math.max(2, Math.floor((availableParallelism() - loadavg()[0]) / 2)));
const testCommand = (files: string[], report = "") =>
	fill(tests?.run ?? "", { files: files.map(quote).join(" "), report: report && quote(report), workers: String(workers) });

// --replay <files>: the base side of the pre-existing rule, those files alone in this same environment.
if (replay) {
	const files = args.slice(1);
	if (!tests) refuse("--replay needs the precheck.tests setting");
	if (!files.length) refuse("--replay needs the failing test files; with none, the whole suite would run");
	process.exit(spawnSync("sh", ["-c", testCommand(files)], { env, stdio: "inherit" }).status ?? 1);
}

const common = git("rev-parse", "--path-format=absolute", "--git-common-dir");
const repo = dirname(common);
// CI keeps no per-test record for long, so the test job logs of failed CI runs (settings: precheck.tests.history) are
// read into a cache beside the repository, newest first and 4 runs at a time, while the steps below run. The unit order
// counts the runs that name each file.
const FAILURES = join(common, "shepherd-ci-failures.json");
const SINCE = new Date(Date.now() - 30 * 86_400_000).toISOString();
let failures: Record<string, { at: string; files: string[] }> = {};
try {
	failures = JSON.parse(readFileSync(FAILURES, "utf8"));
} catch {}
const gh = (...args: string[]) =>
	new Promise<string | undefined>((done) => {
		const child = spawn("gh", args, { env: githubEnv(historyRepo || undefined), stdio: ["ignore", "pipe", "ignore"], timeout: 60_000 });
		let out = "";
		child.stdout.on("data", (chunk) => (out += chunk));
		child.on("close", (code) => done(code === 0 ? out : undefined));
		child.on("error", () => done(undefined));
	});
const history = tests?.history;
const historyRepo = history && githubTargets(loaded.config).repository;
async function readRun({ databaseId: id, createdAt: at }: { databaseId: number; createdAt: string }) {
	const jobs: { id: number; name: string; conclusion: string }[] | undefined = JSON.parse(
		(await gh("api", `repos/{owner}/{repo}/actions/runs/${id}/jobs?per_page=100`)) ?? "{}",
	).jobs;
	const failed = (jobs ?? []).filter((j) => j.conclusion === "failure" && new RegExp(history?.job ?? "").test(j.name));
	const logs = await Promise.all(failed.map((j) => gh("api", "--allow-escape-sequences", `repos/{owner}/{repo}/actions/jobs/${j.id}/logs`)));
	// A failed read is retried by the next run, never cached as a run with no failing file.
	if (jobs && !logs.includes(undefined)) failures[id] = { at, files: failingFiles(logs.join("\n")) };
}
if (history && historyRepo)
	void (async () => {
		const args = ["--workflow", history.workflow, "--status", "failure", "--created", `>=${SINCE.slice(0, 10)}`, "--limit", "1000", "--json", "databaseId,createdAt"];
		const listed: { databaseId: number; createdAt: string }[] | null = JSON.parse((await gh("run", "list", ...args)) ?? "null");
		if (!listed) return;
		// The listing returns at most the newest 1,000 runs: that is the window, and a run that left it is no longer counted.
		const ids = new Set(listed.map((r) => String(r.databaseId)));
		for (const id of Object.keys(failures)) if (!ids.has(id)) delete failures[id];
		const todo = listed.filter((r) => !failures[r.databaseId]);
		for (let i = 0; i < todo.length; i += 4) {
			await Promise.all(todo.slice(i, i + 4).map(readRun));
			writeFileSync(`${FAILURES}.${process.pid}`, JSON.stringify(failures));
			renameSync(`${FAILURES}.${process.pid}`, FAILURES);
		}
	})().catch(() => {});

const base = git("merge-base", loaded.baseRef, "HEAD");
const tree = git("write-tree");
// Receipts live in the worktree's git dir, which gate.ts record reads and the worktree's removal deletes.
const shepherd = join(git("rev-parse", "--absolute-git-dir"), "shepherd");
mkdirSync(shepherd, { recursive: true });
const prior: any[] = (existsSync(join(shepherd, "receipts.jsonl")) ? readFileSync(join(shepherd, "receipts.jsonl"), "utf8") : "")
	.split("\n")
	.filter(Boolean)
	.map((line) => JSON.parse(line))
	.filter((r) => r.kind === "precheck" && r.base === base && r.policy === loaded.policy.hash);
// A rerun on this fork point starts from its last clean run (chained to a clean full run) whose tree still exists, and
// checks only the change since (SKILL.md stage 4): the candidate is parented on that tree, so a command that selects by
// {base}...{candidate} reads just the delta.
const startRun = full ? undefined : prior.filter((r) => cleanStart(r, prior)).at(-1);
// The scratch commits below are never pushed, and must not need a git identity this machine may not have.
const IDENT = ["-c", "user.name=Shepherd", "-c", "user.email=shepherd@localhost"];
const from =
	startRun && spawnSync("git", ["cat-file", "-e", `${startRun.tree}^{tree}`]).status === 0
		? git(...IDENT, "commit-tree", startRun.tree, "-p", base, "-m", "precheck start")
		: undefined;
const cand = git(...IDENT, "commit-tree", tree, "-p", from ?? "HEAD", "-m", "precheck");
const refs = { base: from ?? base, candidate: cand };
if (from) console.log(`precheck: incremental, from the clean run that started at ${startRun.start} (tree ${startRun.tree.slice(0, 10)})`);
const receipt = (fields: object) => {
	const row = { kind: "precheck", start, end: Date.now(), base, tree, policy: loaded.policy.hash, ...fields };
	appendFileSync(join(shepherd, "receipts.jsonl"), `${JSON.stringify(row)}\n`);
	// The user-level copy outlives the worktree, as gate.ts's does; a failed copy never fails precheck.
	try {
		mkdirSync(HOME, { recursive: true });
		appendFileSync(join(HOME, "history.jsonl"), `${JSON.stringify({ worktree: basename(process.cwd()), repo, ...row })}\n`);
	} catch {}
};

type Result = { name: string; status: "ok" | "FAIL" | "skip"; reason?: string };
const results: Result[] = [];
const left = () => BUDGET_MS - (Date.now() - start) - GRACE_MS;
const skip = (name: string, reason: string) => {
	results.push({ name, status: "skip", reason });
	console.log(`skip       ${name} (${reason})`);
};

const killGroup = (pid: number | undefined, signal: NodeJS.Signals) => {
	try {
		if (pid) process.kill(-pid, signal);
	} catch {}
};
// A step runs in its own process group, so stopping precheck must take that group down too.
let current: number | undefined;
let lastLog = "";
for (const signal of ["SIGINT", "SIGTERM"] as const)
	process.on(signal, () => {
		killGroup(current, "SIGKILL");
		process.exit(130);
	});

// Runs one shell command in its own process group within the time left; returns its stdout on success. A planner (the
// test selector) reports only when it fails.
async function run(name: string, command: string, planner = false): Promise<string | undefined> {
	if (left() <= 0) return void skip(name, "time budget");
	const t = Date.now();
	const child = spawn("sh", ["-c", command], { detached: true, env, stdio: ["ignore", "pipe", "pipe"] });
	current = child.pid;
	let log = "";
	let out = "";
	child.stdout.on("data", (chunk) => {
		log += chunk;
		out += chunk;
	});
	child.stderr.on("data", (chunk) => (log += chunk));
	let timedOut = false;
	const code = await new Promise<number | null>((resolve) => {
		// The whole process group: SIGTERM, then SIGKILL after the grace.
		const timer = setTimeout(() => {
			timedOut = true;
			killGroup(child.pid, "SIGTERM");
			setTimeout(() => {
				killGroup(child.pid, "SIGKILL");
				resolve(null);
			}, GRACE_MS);
		}, left());
		child.on("close", (exit) => {
			if (timedOut) return; // a timed-out step resolves only after its group's SIGKILL
			clearTimeout(timer);
			resolve(exit);
		});
	});
	lastLog = log;
	const seconds = ((Date.now() - t) / 1000).toFixed(1);
	if (timedOut) return void skip(name, `left to CI (time budget, ran ${seconds}s)`);
	if (code === 0 && planner) return out;
	results.push({ name, status: code === 0 ? "ok" : "FAIL" });
	console.log(`${code === 0 ? "ok  " : "FAIL"} ${seconds.padStart(6)}s ${name}`);
	if (code !== 0) console.log(log.trimEnd().split("\n").slice(-30).join("\n"));
	return code === 0 ? out : undefined;
}

if (settings.ciOnly) console.log("precheck: local checks deferred by policy. Merge requires a passing check on the PR head.");
for (const step of settings.steps) await run(step.name, fill(step.run, refs));

// Failing tests by name, and the log gate.ts compares with the base's; a failure no test explains is unattributed.
const unitLog = join(shepherd, `precheck-${start}.log`);
const failed: string[] = [];
let unattributed = false;
// Each failed slice on its own report and log, so one slice's named failures never hide another's unattributed one.
// Only a vitest JSON report names tests; with any other runner every failure is unattributed.
function readFailures(slices: { report: string; log: string }[]) {
	writeFileSync(unitLog, slices.map((s) => s.log).join("\n"));
	for (const { report, log } of slices) {
		const before = failed.length;
		// Any vitest error banner but "Failed Tests N" (Failed Suites, Unhandled Errors, Source and Collect errors, ...).
		if (tests?.report !== "vitest" || !existsSync(report) || /^⎯+ (?!Failed Tests \d+ ⎯)[^⎯\n]+ ⎯+$/m.test(log)) unattributed = true;
		for (const file of tests?.report === "vitest" && existsSync(report) ? JSON.parse(readFileSync(report, "utf8")).testResults : []) {
			if (file.message?.trim()) unattributed = true;
			const failedAssertions = file.assertionResults.filter((a: { status: string }) => a.status === "failed");
			for (const a of failedAssertions) failed.push([relative(process.cwd(), file.name), ...a.ancestorTitles, a.title].join(" > "));
			// A file that failed before any assertion (a suite or import error) is named by its path, so a rerun keeps it.
			if (file.status === "failed" && !failedAssertions.length) failed.push(relative(process.cwd(), file.name));
		}
		if (failed.length === before) unattributed = true;
	}
	for (const test of failed) console.log(`  FAIL ${test}`);
	if (unattributed) console.log("  FAIL unattributed: a failure no test names (see the log above)");
}

if (tests) {
	const failedSlices: { report: string; log: string }[] = [];
	const listed = !full && tests.select ? await run("unit tests", fill(tests.select, refs), true) : undefined;
	if (full || !tests.select) {
		// No selector: the whole suite, once.
		const report = join(shepherd, `precheck-${start}-0.json`);
		await run("unit tests", testCommand([], report));
		if (results.at(-1)?.status === "FAIL") failedSlices.push({ report, log: lastLog });
	} else if (listed !== undefined) {
		// The order's inputs (SKILL.md stage 4): files red earlier on this fork point while they exist, the change since the
		// fork point, CI's failure counts, and the files another worktree's precheck saw fail in the last 7 days.
		const planned = [...new Set(listed.split("\n").map((line) => line.trim()).filter(Boolean))];
		const earlier = [...new Set(prior.flatMap((r) => (r.failed ?? []).map((test: string) => test.split(" > ")[0])))].filter((f) => existsSync(f));
		const changed = new Set(git("diff", "--name-only", base, cand).split("\n"));
		const counted = Object.values(failures).filter((r) => r.at >= SINCE);
		const fails = new Map<string, number>();
		for (const file of counted.flatMap((r) => r.files)) fails.set(file, (fails.get(file) ?? 0) + 1);
		const last = new Set<string>();
		try {
			for (const line of readFileSync(join(HOME, "history.jsonl"), "utf8").split("\n").filter(Boolean)) {
				const r = JSON.parse(line);
				if (r.kind === "precheck" && r.repo === repo && r.worktree !== basename(process.cwd()) && r.start >= Date.now() - 7 * 86_400_000)
					for (const test of r.failed ?? []) last.add(test.split(" > ")[0]);
			}
		} catch {}
		// A plan that fits the time left at the settings' pace runs whole; one that does not runs groups 1-4 only and
		// leaves the rest to CI.
		const fits = planned.length * tests.msPerFile <= left();
		const unit = riskOrder(planned, { earlier, changed, fails, last, fits, first: matcher(tests.first) });
		const oldest = counted.map((r) => r.at).sort()[0];
		const heldBack = [...new Set([...earlier, ...planned])].filter((f) => last.has(f) && !changed.has(f)).length;
		if (!planned.length && !earlier.length) skip("unit tests", "no unit files");
		else
			console.log(
				`precheck: unit order: ${unit.length} files to run of ${planned.length} planned${fits ? "" : " (groups 1-4: the plan does not fit)"}, ` +
					`${counted.length} CI runs of failure history${oldest ? ` since ${oldest.slice(0, 10)}` : ""}, ${heldBack} held back as failing in another worktree, ${workers} workers`,
			);
		// Each slice fills half the time left at this run's measured pace (the first at the settings' estimate), so one twice
		// as slow still finishes. A slice the budget stops reports nothing, and its files are left to CI with the rest.
		let done = 0;
		let msPerFile = tests.msPerFile;
		for (let size = 0; done < unit.length && (size = Math.floor(left() / 2 / msPerFile)) > 0; ) {
			const slice = unit.slice(done, done + size);
			const report = join(shepherd, `precheck-${start}-${done}.json`);
			const sliceStart = Date.now();
			await run(`unit tests (${slice.length} files)`, testCommand(slice, report));
			if (results.at(-1)?.status === "skip") {
				results.pop(); // run()'s own time-budget skip: cleanStart must see only "files left to CI"
				break;
			}
			if (results.at(-1)?.status === "FAIL") failedSlices.push({ report, log: lastLog });
			msPerFile = (Date.now() - sliceStart) / slice.length;
			done += slice.length;
		}
		const ran = new Set(unit.slice(0, done));
		const leftToCI = planned.filter((f) => !ran.has(f)).length;
		if (leftToCI) skip("unit tests", `${leftToCI} of ${planned.length} files left to CI (time budget)`);
		// Every earlier-red file is an owed rerun, in the plan or not: one queued but not reached is a time-budget skip,
		// which no later run starts from; one group 6 held back says so.
		const owed = earlier.filter((f) => !ran.has(f));
		if (owed.length)
			skip("unit tests", `${owed.length} earlier-red files not rerun (${owed.some((f) => unit.includes(f)) ? "time budget" : "held back as failing in another worktree"})`);
	}
	if (failedSlices.length) readFailures(failedSlices);
}

// Steps read the working directory, so an edit made while they ran voids the result.
if (git("write-tree") !== tree || dirty()) {
	receipt({ void: true });
	refuse("the tree changed while precheck ran; its results are not the reviewed tree's, rerun it");
}

const red = results.filter((r) => r.status === "FAIL").map((r) => r.name);
const ran = results.filter((r) => r.status !== "skip").length;
const skipped = results.filter((r) => r.status === "skip").map((r) => `${r.name} (${r.reason})`);
if (settings.ciOnly) skipped.push("local checks (CI only)");
// What the start run left to CI was never run on this lineage either.
if (from) for (const s of startRun.skipped ?? []) if (/files left to CI/.test(s) && !skipped.includes(s)) skipped.push(s);
console.log(
	`precheck: tree ${tree.slice(0, 10)}, ${settings.ciOnly ? "CI only" : `${ran - red.length}/${ran} ok`}, red: ${red.join("; ") || "none"}, ` +
		`skipped: ${skipped.join("; ") || "none"}, ${Math.round((Date.now() - start) / 1000)}s`,
);
receipt({ full, ran, red, failed, unattributed, log: existsSync(unitLog) ? unitLog : null, skipped, since: from ? startRun.start : undefined });
process.exit(red.length ? 1 : 0);
