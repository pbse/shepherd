// Shepherd's setup helpers.
//   shepherd doctor            what this machine and repository have, what is missing, and how to fix it
//   shepherd init [--force]    write the owner's settings for the reviewers this machine has
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { HOME, loadConfig, mainCheckout, readKey, SKILL_DIR } from "./config.ts";
import { expectedSeats, loadSettings, type Settings } from "./roster.ts";

const has = (command: string) => !!command && spawnSync("sh", ["-c", 'command -v "$0"', command], { stdio: "ignore" }).status === 0;
const ok = (cmd: string, ...args: string[]) => spawnSync(cmd, args, { stdio: "ignore" }).status === 0;
// The command a seat needs on this machine.
const cliOf = (runner: string, command?: string[]) => (runner === "command" ? (command?.[0] ?? "") : runner);
const usable = (runner: string, command?: string[]) => has(cliOf(runner, command)) && (runner !== "agy" || has("jq"));
const ponytail = () => existsSync(join(homedir(), ".claude/plugins/cache/ponytail"));
const defaults = (): Settings => loadSettings(JSON.parse(readFileSync(join(SKILL_DIR, "shepherd.defaults.json"), "utf8")));
const [verb, ...rest] = process.argv.slice(2);

if (verb === "init") {
	// Settings for what is installed here: the default seats whose CLI exists, as many reviewers as every author can
	// still be given from another family (two at most), the owner as decider without a decision service's key, and no
	// simplicity pass without its plugin. It is written out, so nothing is weakened silently, and `gate.ts record`
	// names every setting that differs from the defaults in the pull request.
	const file = join(HOME, "config.json");
	if (existsSync(file) && !rest.includes("--force")) {
		console.error(`shepherd: ${file} exists; edit it, or pass --force to replace it`);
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
	console.log(`wrote ${file}:\n${JSON.stringify(config, null, "\t")}\nEdit it freely (docs/configuration.md). Next: shepherd doctor`);
} else if (verb === "doctor") {
	let bad = 0;
	const line = (good: boolean | "warn", what: string, fix = "") => {
		if (good === false) bad++;
		console.log(`${good === true ? "ok  " : good === "warn" ? "note" : "FAIL"} ${what}${good === true || !fix ? "" : `\n     -> ${fix}`}`);
	};
	line(true, `runtime: ${process.versions.bun ? `Bun ${process.versions.bun}` : `Node ${process.versions.node}`}`);
	line(has("git"), "git", "install git");
	line(has("gh") && ok("gh", "auth", "status"), "gh, signed in", "install the GitHub CLI, then: gh auth login");
	const inRepo = ok("git", "rev-parse", "--show-toplevel");
	line(inRepo ? true : "warn", inRepo ? "inside a git repository" : "not inside a git repository: run doctor in the repository you will work in for the checks below");
	if (inRepo) {
		process.chdir(spawnSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).stdout.trim());
		try {
			const { config, baseRef, files, policy } = loadConfig();
			line(true, `settings: ${files.join(" + ")}`);
			line(true, `base branch ${baseRef}; policy ${policy.hash}${policy.changed.length ? `, changed from defaults: ${policy.changed.join(", ")}` : " (the defaults)"}`);
			for (const author of Object.keys(config.authors))
				for (const stage of ["plan", "diff"] as const) {
					// An author this machine does not have is only noted: you will not write with it here.
					const level = has(author) ? false : "warn";
					const seats = expectedSeats(config, stage, author);
					if (!Array.isArray(seats)) {
						line(level, `${stage} review of ${author}'s work: ${seats.error}`, "add a reviewer from another family or lower the count: shepherd init --force, or docs/configuration.md");
						continue;
					}
					for (const name of seats) {
						const seat = config[stage].seats[name];
						const cli = cliOf(seat.runner, seat.command);
						line(usable(seat.runner, seat.command) ? true : level, `${stage} review of ${author}'s work: ${name} (${cli})`, `install ${cli}${seat.runner === "agy" ? " and jq" : ""}, or drop the seat: shepherd init --force`);
					}
				}
			const by = config.decision.by;
			if (typeof by === "string" && by !== "owner") {
				const name = by.startsWith("gpt-") ? "OPENAI_API_KEY" : "TYPESAFE_API_KEY";
				const key = await readKey(name, join(mainCheckout(), config.decision.keyFile ?? ".env"));
				line(key ? true : "warn", `decider ${by}`, `no ${name} found, so every decision after failed rounds goes to you. Set it, or say so: "decision": {"by": "owner"}`);
			} else line(true, `decider: ${typeof by === "string" ? "you" : by.command[0]}`);
			if (config.simplify) line(ponytail() ? true : "warn", `simplicity pass: ${config.simplify.skill ?? config.simplify.line}`, 'the Ponytail plugin was not found; do the pass by hand, or turn it off: "simplify": null');
			if (config.tracker.kind === "linear") line(!!(await readKey("LINEAR_API_KEY", join(mainCheckout(), ".env"))), "tracker: Linear", 'set LINEAR_API_KEY, or use GitHub Issues: "tracker": {"kind": "github"}');
			else line(true, "tracker: GitHub Issues");
			if (!config.precheck.steps.length && !config.precheck.tests) line("warn", "precheck: nothing configured, so CI is the only check before review", "add your lint, typecheck and test commands under precheck (docs/configuration.md)");
		} catch (error) {
			line(false, `settings: ${error instanceof Error ? error.message : error}`);
		}
	}
	console.log(bad ? `\n${bad} problem${bad === 1 ? "" : "s"} to fix. The quickest start: shepherd init` : "\nReady. In your agent: /Shepherd <ticket>");
	process.exit(bad ? 1 : 0);
} else {
	console.error("usage: shepherd doctor | shepherd init [--force]");
	process.exit(2);
}
