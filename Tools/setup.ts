// Shepherd's setup helpers.
//   shepherd doctor            what this machine and repository have, what is missing, and how to fix it
//   shepherd init [--force]    write the detected machine settings for repositories without a team file
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { HOME, loadConfig, mainCheckout, readKey, SKILL_DIR } from "./config.ts";
import { expectedSeats, loadSettings, type Settings } from "./roster.ts";

const has = (command: string) => !!command && spawnSync("sh", ["-c", 'command -v "$0"', command], { stdio: "ignore" }).status === 0;
const ok = (cmd: string, ...args: string[]) => spawnSync(cmd, args, { stdio: "ignore", timeout: 10_000 }).status === 0;
// The command a seat needs on this machine.
const cliOf = (runner: string, command?: string[]) => (runner === "command" ? (command?.[0] ?? "") : runner);
const usable = (runner: string, command?: string[]) => has(cliOf(runner, command)) && (runner !== "agy" || has("jq"));
const ponytail = () => existsSync(join(homedir(), ".claude/plugins/cache/ponytail"));
const defaults = (): Settings => loadSettings(JSON.parse(readFileSync(join(SKILL_DIR, "shepherd.defaults.json"), "utf8")));
const [verb, ...rest] = process.argv.slice(2);

if (verb === "init") {
	// Machine suggestions are used only when the target repository has no team configuration.
	const file = join(HOME, "machine.json");
	if (existsSync(file) && !rest.includes("--force")) {
		console.error(`shepherd: ${file} exists. Pass --force to refresh machine detection.`);
		process.exit(1);
	}
	const base = defaults();
	const config: Record<string, any> = {};
	const installed = Object.keys(base.authors).filter(has);
	const authors = installed.length ? installed : Object.keys(base.authors);
	for (const stage of ["plan", "diff"] as const) {
		const seats = Object.entries(base[stage].seats);
		const kept = seats.filter(([, seat]) => usable(seat.runner, seat.command));
		const outside = (author: string) => kept.filter(([, seat]) => seat.family !== base.authors[author]).length;
		const count = Math.min(base[stage].count, ...authors.map(outside));
		const dropped = Object.fromEntries(seats.filter(([name]) => !kept.some(([k]) => k === name)).map(([name]) => [name, null]));
		if (count < 1) console.error(`shepherd: ${stage}: no reviewer from another model family is installed. Install the Codex CLI or Claude Code (whichever you do not write with), then run: shepherd init --force`);
		if (Object.keys(dropped).length || count !== base[stage].count)
			config[stage] = { ...(count !== base[stage].count ? { count: Math.max(1, count) } : {}), ...(Object.keys(dropped).length ? { seats: dropped } : {}) };
	}
	if (typeof base.decision.by === "string" && base.decision.by !== "owner" && !process.env[base.decision.by.startsWith("gpt-") ? "OPENAI_API_KEY" : "TYPESAFE_API_KEY"]) config.decision = { by: "owner" };
	if (base.simplify && !ponytail()) config.simplify = null;
	if (!process.env.LINEAR_API_KEY) config.tracker = { kind: "github" };
	loadSettings(base, config); // refuses a result the gate would refuse
	mkdirSync(HOME, { recursive: true });
	writeFileSync(file, `${JSON.stringify(config, null, "\t")}\n`);
	console.log(`wrote ${file}:\n${JSON.stringify(config, null, "\t")}\nThese suggestions apply in repositories without team settings. Set personal overrides in ${join(HOME, "config.json")}. Run shepherd doctor in your target repository.`);
} else if (verb === "doctor") {
	const author = rest[0] === "--author" && rest.length === 2 ? rest[1] : undefined;
	if (rest.length && !author) { console.error("usage: shepherd doctor [--author <configured name>]"); process.exit(2); }
	let bad = 0;
	const line = (good: boolean | "warn", what: string, fix = "") => {
		if (good === false) bad++;
		console.log(`${good === true ? "ok  " : good === "warn" ? "note" : "FAIL"} ${what}${good === true || !fix ? "" : `\n     -> ${fix}`}`);
	};
	line(true, `runtime: ${process.versions.bun ? `Bun ${process.versions.bun}` : `Node ${process.versions.node}`}`);
	line(has("git"), "git", "install git");
	const signedIn = has("gh") && ok("gh", "auth", "status");
	line(signedIn, "gh, signed in", "install the GitHub CLI, then: gh auth login");
	const inRepo = ok("git", "rev-parse", "--show-toplevel");
	line(inRepo, "inside a git repository", "run doctor in the repository you will work in");
	if (inRepo) {
		process.chdir(spawnSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).stdout.trim());
		try {
			const { config, baseRef, files, policy, testManager } = loadConfig();
			line(true, `settings: ${files.join(" + ")}`);
			line(true, `base branch ${baseRef}; policy ${policy.hash}${policy.changed.length ? `, changed from defaults: ${policy.changed.join(", ")}` : " (the defaults)"}`);
			if (existsSync(join(HOME, "config.json"))) line("warn", "personal config.json overrides team settings", "review this file if an older init created it");
			line(author ? Object.hasOwn(config.authors, author) : Object.keys(config.authors).some(has), `session author: ${author ?? "local CLI"}`, "select your session with shepherd doctor --author <configured name>");
			const repo = signedIn && spawnSync("gh", ["repo", "view", "--json", "nameWithOwner,hasIssuesEnabled"], { encoding: "utf8", timeout: 10_000 });
			const target = repo && repo.status === 0 ? JSON.parse(repo.stdout) : undefined;
			line(!!target?.nameWithOwner, `GitHub repository${target?.nameWithOwner ? " " + target.nameWithOwner : ""}`, "set the GitHub remote and give gh access");
			for (const authorName of author ? [author] : Object.keys(config.authors))
				for (const stage of ["plan", "diff"] as const) {
					// An author this machine does not have is only noted: you will not write with it here.
					const level = author !== undefined || has(authorName) ? false : "warn";
					const seats = expectedSeats(config, stage, authorName);
					if (!Array.isArray(seats)) {
						line(level, `${stage} review of ${authorName}'s work: ${seats.error}`, "configure the required reviewers from other families");
						continue;
					}
					for (const name of seats) {
						const seat = config[stage].seats[name];
						const cli = cliOf(seat.runner, seat.command);
						line(usable(seat.runner, seat.command) ? true : level, `${stage} review of ${authorName}'s work: ${name} (${cli})`, `install ${cli}${seat.runner === "agy" ? " and jq" : ""}`);
					}
				}
			const by = config.decision.by;
			if (typeof by === "string" && by !== "owner") {
				const name = by.startsWith("gpt-") ? "OPENAI_API_KEY" : "TYPESAFE_API_KEY";
				const key = await readKey(name, resolve(mainCheckout(), config.decision.keyFile ?? ".env"));
				line(!!key, `decider ${by} credential configured`, `set ${name} for automatic decisions, or explicitly choose "owner"`);
			} else if (typeof by === "string") line(true, "decider: you");
			else line(has(by.command[0]), `decider: ${by.command[0]}`, "install the configured decision command");
			if (config.simplify) line(ponytail() ? true : "warn", `simplicity pass: ${config.simplify.skill ?? config.simplify.line}`, 'the Ponytail plugin was not found; do the pass by hand, or turn it off: "simplify": null');
			if (config.tracker.kind === "linear") line(!!(await readKey("LINEAR_API_KEY", join(mainCheckout(), ".env"))), "tracker: Linear", 'set LINEAR_API_KEY, or use GitHub Issues: "tracker": {"kind": "github"}');
			else line(target?.hasIssuesEnabled === true, "tracker: GitHub Issues", "enable Issues on the target repository or configure Linear");
			const checks = config.precheck;
			if (testManager) line(has(testManager), `package test command: ${testManager} run test`, `install ${testManager} or configure the team's precheck`);
			line(!!(checks.steps.length || checks.tests || checks.ciOnly), checks.ciOnly ? "precheck: CI only (a passing check is required on the PR head)" : `precheck: ${[...checks.steps.map(s => s.name), ...(checks.tests ? ["tests"] : [])].join(", ") || "none"}`, "configure precheck.steps, precheck.tests, or explicitly choose precheck.ciOnly");
			for (const [stage, skills] of Object.entries(config.hooks)) if (skills.length) line(true, `${stage} skills: ${skills.join(", ")}`);
		} catch (error) {
			line(false, `settings: ${error instanceof Error ? error.message : error}`);
		}
	}
	console.log(bad ? `\n${bad} problem${bad === 1 ? "" : "s"} to fix.` : "\nSetup checks passed. In your agent: /Shepherd <ticket>. The run verifies reviewer access and actual check results.");
	process.exit(bad ? 1 : 0);
} else {
	console.error("usage: shepherd doctor | shepherd init [--force]");
	process.exit(2);
}
