#!/usr/bin/env bun
// Shepherd metrics: the author's merged PRs in a window, Shepherd PRs (Verified, Rounds and Precheck lines) against the rest.
//   bun <skill>/Tools/metrics.ts [--since YYYY-MM-DD] [--until YYYY-MM-DD] [--author <login>]      (inside the repository)
// Read-only `gh` calls. Defaults: the 30 days up to today, the signed-in gh user. A PR's first CI run is attempt 1 of
// its first `CI` run created after the PR opened (a rerun overwrites a run's conclusion, so attempt 1 is read).

import { spawnSync } from "node:child_process";
import { githubEnv, githubTargets } from "./github.ts";
import { loadConfig } from "./config.ts";
import { median, summarize } from "./roster.ts";

let hostEnv: NodeJS.ProcessEnv | undefined;
const sh = (cmd: string, args: string[]) => spawnSync(cmd, args, { env: hostEnv, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
process.chdir(sh("git", ["rev-parse", "--show-toplevel"]).stdout.trim());
// A settings or destination problem is one line with its fix, like the gate's refusals.
const fail = (error: unknown): never => {
	console.error(`metrics: ${error instanceof Error ? error.message : error}`);
	process.exit(1);
};
const { precheck, target } = (() => {
	try {
		const config = loadConfig().config;
		return { precheck: config.precheck, target: githubEnv(githubTargets(config).repository) };
	} catch (error) {
		return fail(error);
	}
})();
hostEnv = target;
const REPO = target.GH_REPO!.split("/").slice(-2).join("/");
if (!REPO) throw new Error("gh could not name this repository; run it inside one, signed in");
const DAY = 86_400_000;
// The CI workflow and its test jobs (settings: precheck.tests.history), and the CI steps precheck also runs: a precheck
// step covers the CI step of the same name.
const WORKFLOW = precheck.tests?.history?.workflow ?? "CI";
const TEST_JOB = new RegExp(precheck.tests?.history?.job ?? "^test\\b");
const covers = (step: string) => precheck.steps.some((s) => step === s.name || step.endsWith(` :: ${s.name}`));

const arg = (name: string) => {
	const i = process.argv.indexOf(`--${name}`);
	return i > 0 ? process.argv[i + 1] : undefined;
};
const until = arg("until") ?? new Date().toISOString().slice(0, 10);
// 30 days counting both ends, as `merged:since..until` does.
const since = arg("since") ?? new Date(Date.parse(until) - 29 * DAY).toISOString().slice(0, 10);
const author = arg("author") ?? sh("gh", ["api", "user", "-q", ".login"]).stdout.trim();
// ~850 calls per 30-day window; GitHub answers an occasional 502 (seen on the first full run), so 5xx gets 2 retries.
async function ghText(args: string[], tries = 3): Promise<string> {
	const r = sh("gh", ["api", ...args]);
	if (r.status === 0) return r.stdout;
	if (tries > 1 && /HTTP 5\d\d/.test(r.stderr)) {
		await new Promise((done) => setTimeout(done, 3000));
		return ghText(args, tries - 1);
	}
	throw new Error(`gh api ${args.join(" ")}: ${r.stderr.trim()}`);
}
const gh = async (args: string[]) => JSON.parse(await ghText(args));
// Every page, as one JSON value per line; a total that does not match stops the report rather than use partial data.
async function paged(path: string, jq: string, total: number): Promise<string[]> {
	const lines = (await ghText(["--paginate", path, "--jq", jq])).trim().split("\n").filter(Boolean);
	if (lines.length < total) throw new Error(`${path}: paged ${lines.length} of ${total}`);
	return lines;
}

async function search<T>(query: string, fields: string): Promise<T[]> {
	const q = `query($q:String!,$after:String){search(query:$q,type:ISSUE,first:50,after:$after){issueCount
		pageInfo{hasNextPage endCursor} nodes{... on PullRequest{${fields}}}}}`;
	const rows: T[] = [];
	for (let after: string | undefined; ; ) {
		const page = (await gh(["graphql", "-f", `query=${q}`, "-f", `q=${query}`, ...(after ? ["-f", `after=${after}`] : [])]))
			.data.search;
		rows.push(...page.nodes.filter(Boolean));
		if (!page.pageInfo.hasNextPage) {
			if (page.issueCount !== rows.length) throw new Error(`search capped at ${rows.length} of ${page.issueCount}: ${query}`);
			return rows;
		}
		after = page.pageInfo.endCursor;
	}
}

type Pr = { number: number; title: string; body: string; createdAt: string; mergedAt: string; headRefName: string;
	commits: { totalCount: number; nodes: { commit: { committedDate: string; messageHeadline: string } }[] };
	files: { totalCount: number; nodes: { path: string; changeType?: string }[] } };
const prs = await search<Pr>(
	`repo:${REPO} is:pr is:merged author:${author} merged:${since}..${until}`,
	`number title body createdAt mergedAt headRefName commits(first:100){totalCount nodes{commit{committedDate messageHeadline}}}
	 files(first:100){totalCount nodes{path changeType}}`,
);
// Only the files API names a rename's old path, so a PR with a rename or more than 100 files is read there.
for (const pr of prs.filter((p) => p.files.totalCount < 3000 && (p.files.totalCount > 100 || p.files.nodes.some((f) => f.changeType === "RENAMED")))) {
	const jq = ".[] | .filename, (.previous_filename // empty)";
	const names = await paged(`repos/${REPO}/pulls/${pr.number}/files?per_page=100`, jq, Math.min(pr.files.totalCount, 3000));
	pr.files.nodes = names.map((path) => ({ path }));
}
for (const pr of prs.filter((p) => p.commits.totalCount > 100)) {
	const jq = '.[] | {commit: {committedDate: .commit.committer.date, messageHeadline: (.commit.message | split("\\n")[0])}}';
	const lines = await paged(`repos/${REPO}/pulls/${pr.number}/commits?per_page=100`, jq, pr.commits.totalCount);
	pr.commits.nodes = lines.map((line) => JSON.parse(line));
}

type First = { conclusion: string | null; failed: string[] };
async function firstAttempt(pr: Pr): Promise<First | null> {
	const path = `repos/${REPO}/actions/runs?branch=${encodeURIComponent(pr.headRefName)}&event=pull_request&per_page=100`;
	const page = await gh([path]);
	// Runs come newest first, so a branch with more than 100 runs needs every page to find its first one.
	// Page 1 alone would pick a later run of such a branch in place of its first.
	const runs =
		page.total_count > 100
			? (await paged(path, ".workflow_runs[]", page.total_count)).map((line) => JSON.parse(line))
			: page.workflow_runs;
	const run = runs
		.filter((r: { name: string; created_at: string }) => r.name === WORKFLOW && r.created_at >= pr.createdAt && r.created_at <= pr.mergedAt)
		.sort((a: { created_at: string }, b: { created_at: string }) => a.created_at.localeCompare(b.created_at))[0];
	if (!run) return null;
	const attempt = run.run_attempt > 1 ? await gh([`repos/${REPO}/actions/runs/${run.id}/attempts/1`]) : run;
	if (attempt.conclusion !== "failure") return { conclusion: attempt.conclusion, failed: [] };
	const { jobs, total_count } = await gh([`repos/${REPO}/actions/runs/${run.id}/attempts/1/jobs?per_page=100`]);
	if (total_count > 100) throw new Error(`#${pr.number}: run ${run.id} has ${total_count} jobs, more than one page`);
	const failed = jobs
		.filter((j: { conclusion: string }) => j.conclusion === "failure")
		.flatMap((j: { name: string; steps?: { name: string; conclusion: string }[] }) => {
			// Test shards fold together.
			const job = TEST_JOB.test(j.name) ? "test" : j.name;
			const steps = (j.steps ?? []).filter((s) => s.conclusion === "failure").map((s) => `${job} :: ${s.name}`);
			return steps.length ? steps : [job];
		});
	return { conclusion: attempt.conclusion, failed };
}
const firsts = new Map<number, First | null>();
for (let i = 0; i < prs.length; i += 8)
	await Promise.all(prs.slice(i, i + 8).map(async (pr) => firsts.set(pr.number, await firstAttempt(pr))));

const classOf = (pr: Pr) => {
	const names = pr.files.nodes;
	if (pr.files.totalCount >= 3000 || names.length >= 3000) return "huge";
	const first = firsts.get(pr.number);
	if (!first?.conclusion) return "no-run";
	return first.conclusion === "success" ? "green" : first.conclusion === "failure" ? "red" : first.conclusion;
};
// Rounded per PR to 0.1 min before any median.
const minutes = (pr: Pr) => Math.round((Date.parse(pr.mergedAt) - Date.parse(pr.createdAt)) / 6_000) / 10;
const commitsAfterOpen = (pr: Pr) =>
	pr.commits.nodes.filter(
		(n) => n.commit.committedDate > pr.createdAt && !n.commit.messageHeadline.toLowerCase().startsWith("merge "),
	).length;
const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
const wilson = (k: number, n: number) => {
	const z = 1.96;
	const p = k / n;
	const c = (p + (z * z) / (2 * n)) / (1 + (z * z) / n);
	const h = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / (1 + (z * z) / n);
	return `[${(100 * (c - h)).toFixed(1)}-${(100 * (c + h)).toFixed(1)}]`;
};

// An escape: a revert of the PR, or a fix PR citing it, within 14 days; same-ticket follow-ups are listed, not counted.
const horizon = new Date(Math.min(Date.parse(until) + 15 * DAY, Date.now())).toISOString().slice(0, 10);
const merged: { number: number; title: string; body: string; mergedAt: string }[] = [];
for (let t = Date.parse(since); t <= Date.parse(horizon); t += 7 * DAY) {
	const a = new Date(t).toISOString().slice(0, 10);
	const b = new Date(Math.min(t + 6 * DAY, Date.parse(horizon))).toISOString().slice(0, 10);
	merged.push(...(await search<(typeof merged)[number]>(`repo:${REPO} is:pr is:merged merged:${a}..${b}`, "number title body mergedAt")));
}
// A title's tickets: Linear identifiers (KEY-123) and GitHub issue numbers (#123).
const tickets = (title: string) => new Set(title.toUpperCase().match(/\b[A-Z][A-Z0-9]*-\d+\b|#\d+\b/g) ?? []);
// A link counts by its destination, then the prose by #n forms; RULE-#1 and #404-diagnosis-order are not PRs.
const LINKS = /\[[^\]]*\]\(\s*<?([^\s)>]+)>?(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*\)|<(https?:\/\/[^|>\s]+)\|[^>]*>/g;
const URLS = /https?:\/\/[^\s<>()"'\]|]+/g;
const isPr = (raw: string, n: number) => {
	const url = raw.replace(/[.,;:!?]+$/, "");
	return URL.canParse(url) && new URL(url).host === hostEnv?.GH_HOST && new RegExp(`^/${REPO}/pull/${n}(/|$)`, "i").test(new URL(url).pathname);
};
function cites(q: (typeof merged)[number], n: number): boolean {
	const text = `${q.title}\n${q.body}`;
	if ([...text.matchAll(LINKS)].some((m) => isPr(m[1] ?? m[2], n))) return true;
	const prose = text.replace(LINKS, " ");
	if ((prose.match(URLS) ?? []).some((url) => isPr(url, n))) return true;
	return new RegExp(`(?:(?<![\\w./-])(?:${REPO}#|#\\d+-#?|#)|(?<=\\b(?:[Pp]re|[Pp]ost)-)#)${n}(?!\\w)(?!-(?![\\d#]))`, "i").test(
		prose.replace(URLS, " "),
	);
}
const pairsOf = (pr: Pr) => {
	const ids = tickets(pr.title);
	const end = Date.parse(pr.mergedAt) + 14 * DAY;
	return merged.flatMap((q) => {
		if (q.number === pr.number || Date.parse(q.mergedAt) <= Date.parse(pr.mergedAt) || Date.parse(q.mergedAt) > end) return [];
		const kind =
			/^revert\b/i.test(q.title) && (q.title.includes(pr.title.slice(0, 60)) || cites(q, pr.number))
				? "revert"
				: /^fix/i.test(q.title) && cites(q, pr.number)
					? "fix"
					: /^(fix|revert)/i.test(q.title) && [...tickets(q.title)].some((id) => ids.has(id))
						? "same ticket"
						: undefined;
		return kind ? [{ q, kind }] : [];
	});
};
const elapsed = (pr: Pr) => Date.parse(pr.mergedAt) + 14 * DAY <= Date.now();

const counts = new Map<string, number>();
for (const pr of prs) counts.set(classOf(pr), (counts.get(classOf(pr)) ?? 0) + 1);
console.log(
	`${author} merged ${since}..${until}: ${prs.length} PRs = ${[...counts].sort().map(([k, v]) => `${k} ${v}`).join(" + ")}` +
		"\n(PRs of 3,000 files or more, and cancelled or no-run PRs, are left out of the rows below)\n",
);

// A Shepherd PR carries all three record lines; a list marker before a key is fine.
const field = (pr: Pr, key: string) => pr.body.match(new RegExp(`^[-*\\s]*(?:\\*\\*)?${key}:(?:\\*\\*)?[ \\t]*(.*)$`, "m"))?.[1];
const RECORDS = ["Verified", "Rounds", "Precheck"];
// Only gate.ts record writes these two; other skills' PRs also carry Verified: or Reviewers:.
const GATE_LINES = ["Rounds", "Precheck"];
const shepherd = (pr: Pr) => RECORDS.every((key) => field(pr, key) !== undefined);
const slices: [string, Pr[]][] = [
	["shepherd", prs.filter(shepherd)],
	// A PR with a gate line but not every record line is in neither cohort, only in "all" and the incomplete listing.
	["other", prs.filter((pr) => !shepherd(pr) && GATE_LINES.every((key) => field(pr, key) === undefined))],
	["all", prs],
];
const row = (label: string, cell: (xs: Pr[]) => string) =>
	console.log(label.padEnd(34) + slices.map(([, xs]) => cell(xs).padEnd(28)).join(""));
console.log("".padEnd(34) + slices.map(([name]) => name.padEnd(28)).join(""));
const judged = (xs: Pr[]) => xs.filter((pr) => ["green", "red"].includes(classOf(pr)));
row("first-CI green (attempt 1)", (xs) => {
	const n = judged(xs).length;
	const g = judged(xs).filter((pr) => classOf(pr) === "green").length;
	return n ? `${g}/${n} = ${((100 * g) / n).toFixed(1)}% ${wilson(g, n)}` : "-";
});
for (const cls of ["green", "red"])
	row(`median minutes to merge, ${cls}-first`, (xs) => {
		const m = median(xs.filter((pr) => classOf(pr) === cls).map(minutes));
		return Number.isNaN(m) ? "-" : m.toFixed(1);
	});
row("mean commits after opening", (xs) => (judged(xs).length ? mean(judged(xs).map(commitsAfterOpen)).toFixed(2) : "-"));
row("escape candidates (revert, fix citing)", (xs) => {
	const done = judged(xs).filter(elapsed);
	const escaped = done.filter((pr) => pairsOf(pr).some((pair) => pair.kind !== "same ticket"));
	return `${escaped.length}/${done.length}, window open ${judged(xs).length - done.length}`;
});
const precheckOf = (pr: Pr) =>
	field(pr, "Precheck")?.match(/^(\d+)s over (\d+) runs?(?: \((\d+) void\))?, (\d+)s after review, red before the PR: ([^,]*)/);
// The keep-or-drop input; a Shepherd PR whose Precheck line does not parse is unknown and left out.
row("median min to merge + precheck wait", (xs) => {
	const known = judged(xs).filter((pr) => !shepherd(pr) || precheckOf(pr));
	const m = median(known.map((pr) => minutes(pr) + +(precheckOf(pr)?.[4] ?? 0) / 60));
	const unknown = judged(xs).length - known.length;
	return `${Number.isNaN(m) ? "-" : m.toFixed(1)}${unknown ? `, ${unknown} unknown` : ""}`;
});

// Each Shepherd PR with its recorded lines in full, then the summaries the keep-or-drop rules read.
const sheps = slices[0][1];
const partial = prs.filter((pr) => !shepherd(pr) && GATE_LINES.some((key) => field(pr, key) !== undefined));
if (partial.length)
	console.log(
		`\nincomplete records, in neither cohort: ${partial.map((pr) => `#${pr.number} (no ${RECORDS.filter((key) => field(pr, key) === undefined).join(", ")})`).join(", ")}`,
	);
if (sheps.length) console.log("\nshepherd PRs");
for (const pr of sheps) {
	const followUps = elapsed(pr) ? pairsOf(pr).map(({ q, kind }) => `${kind} #${q.number}`).join(", ") || "none" : "window open";
	console.log(
		`  #${pr.number} ${classOf(pr)}, ${minutes(pr)} min, follow-ups: ${followUps}\n    Verified: ${field(pr, "Verified")}\n` +
			`    Rounds: ${field(pr, "Rounds")}\n    Precheck: ${field(pr, "Precheck")}`,
	);
}
if (sheps.length) {
	const kinds = new Map<string, number>();
	for (const pr of sheps) {
		const kind = field(pr, "Verified")?.split(/\s/)[0] || "?";
		kinds.set(kind, (kinds.get(kind) ?? 0) + 1);
	}
	const rounds = sheps.map((pr) => field(pr, "Rounds")?.match(/^plan (\d+), diff (\d+)/)).filter(Boolean) as RegExpMatchArray[];
	const pre = sheps.map(precheckOf).filter(Boolean) as RegExpMatchArray[];
	console.log(`shepherd: Verified ${[...kinds].map(([k, v]) => `${k} ${v}`).join(", ")}`);
	const meanOf = (i: number) => (rounds.length ? mean(rounds.map((r) => +r[i])).toFixed(2) : "-");
	console.log(`shepherd: Rounds mean plan ${meanOf(1)}, diff ${meanOf(2)}, unparsed ${sheps.length - rounds.length}`);
	// Catches by step, for the drop rule.
	const catches = new Map<string, number>();
	for (const p of pre)
		// Split at ";" outside parentheses; a unit-test step's detail is dropped, a typecheck group's kept.
		for (const step of p[5].split(/;(?![^(]*\))/).map((s) => s.trim().replace(/^unit tests \(.*\)$/, "unit tests")))
			if (step && step !== "none") catches.set(step, (catches.get(step) ?? 0) + 1);
	const medianOf = (i: number) => (pre.length ? `${median(pre.map((p) => +p[i]))}s` : "-");
	console.log(
		`shepherd: Precheck median ${medianOf(1)}, after review ${medianOf(4)}, ` +
			`PRs with a catch ${pre.filter((p) => p[5].trim() !== "none").length}/${pre.length}, unparsed ${sheps.length - pre.length}` +
			`\nshepherd: catches by step: ${[...catches].map(([k, v]) => `${k} ${v}`).join(", ") || "none"}`,
	);
	// Per model and effort from the Seats lines: every attempt, medians over the attempts with a known duration.
	const seats = summarize(sheps.map((pr) => field(pr, "Seats")));
	for (const r of seats.rows)
		console.log(
			`shepherd: ${r.model} ${r.effort}: ${r.prs} PRs, ${r.attempts} attempts, ${r.outcomes.PASS + r.outcomes.FAIL} answered ` +
				`(${r.outcomes.FAIL} FAIL), timeout ${r.outcomes.timeout}, capacity ${r.outcomes.capacity}, error ${r.outcomes.error}, cancelled ${r.outcomes.cancelled}, ` +
				`median ${Number.isNaN(r.median) ? "-" : r.median}s, answered ${Number.isNaN(r.answeredMedian) ? "-" : r.answeredMedian}s`,
		);
	console.log(`shepherd: Seats lines unparsed ${seats.unparsed}`);
}

// Exact names, shards folded together; test jobs are "partly" covered (the unit files precheck reached within its budget).
const steps = new Map<string, number>();
for (const pr of prs.filter((p) => classOf(p) === "red"))
	for (const step of new Set((firsts.get(pr.number)?.failed ?? []).map((s) => s.replace(/\(shard \d+\/\d+\)/, "(shard n)"))))
		steps.set(step, (steps.get(step) ?? 0) + 1);
console.log("\nsteps that failed first attempts, by red PRs");
for (const [step, n] of [...steps].sort((a, b) => b[1] - a[1])) {
	const covered = covers(step) ? "covered" : precheck.tests && step.startsWith("test :: ") ? "partly " : "no     ";
	console.log(`${String(n).padStart(4)}  ${covered}  ${step}`);
}
const pairs = judged(prs).filter(elapsed).flatMap((pr) => pairsOf(pr).map((pair) => ({ pr, ...pair })));
if (pairs.length) console.log("\nlater revert and fix PRs within 14 days (same ticket: listed, not counted)");
for (const { pr, q, kind } of pairs) console.log(`  #${pr.number} -> #${q.number} [${kind}] ${q.title.slice(0, 90)}`);
