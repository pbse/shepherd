// Shepherd's setup helpers.
//   shepherd doctor            what this machine and repository have, what is missing, and how to fix it
//   shepherd init [--force]    write the detected machine settings for repositories without a team file
import { spawnSync } from "node:child_process";
import { existsSync, linkSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";
import { decisionKey, decisionKeyName } from "./cap-decision.ts";
import { githubEnv, githubTargets } from "./github.ts";
import { HOME, loadConfig, preferredAuthor, readKey, SKILL_DIR } from "./config.ts";
import { expectedSeats, loadSettings, type Settings } from "./roster.ts";

const has = (command: string) => !!command && spawnSync("sh", ["-c", 'command -v "$0"', command], { stdio: "ignore" }).status === 0;
const ok = (cmd: string, ...args: string[]) => spawnSync(cmd, args, { stdio: "ignore", timeout: 10_000 }).status === 0;
// The command a seat needs on this machine.
const cliOf = (runner: string, command?: string[]) => (runner === "command" ? (command?.[0] ?? "") : runner);
const usable = (runner: string, command?: string[]) => has(cliOf(runner, command)) && (runner !== "agy" || has("jq"));
const ponytail = () => existsSync(join(homedir(), ".claude/plugins/cache/ponytail"));
const defaults = (): Settings => loadSettings(JSON.parse(readFileSync(join(SKILL_DIR, "shepherd.defaults.json"), "utf8")));
const [verb, ...rest] = process.argv.slice(2);

function githubIssues(config: Settings) {
	const repo = githubTargets(config).issueRepository;
	if (!repo) return false;
	const view = spawnSync("gh", ["repo", "view", repo, "--json", "hasIssuesEnabled", "--jq", ".hasIssuesEnabled"], { env: githubEnv(repo), encoding: "utf8", timeout: 10_000 });
	return view.status === 0 && view.stdout.trim() === "true";
}

async function ask(question: string, unattended: string) {
	if (!process.stdin.isTTY || !process.stderr.isTTY) throw new Error(`${question}\n${unattended}`);
	const input = createInterface({ input: process.stdin, output: process.stderr });
	try {
		process.stderr.write(question + " ");
		for await (const line of input) {
			if (line.trim()) return line.trim();
			break;
		}
	} finally {
		input.close();
	}
	throw new Error("Setup stopped before saving. Run shepherd init to resume.");
}

async function init(args: string[]) {
	const { values: flags } = parseArgs({ args, options: {
		force: { type: "boolean" }, author: { type: "string" }, decider: { type: "string" }, "decider-command": { type: "string" },
		"key-file": { type: "string" }, tracker: { type: "string" }, "accept-reviewers": { type: "boolean" },
	} });
	const file = join(HOME, "machine.json");
	const selected = flags.author ?? preferredAuthor();
	const remember = (author?: string) => {
		if (!author) return;
		mkdirSync(HOME, { recursive: true });
		const path = join(HOME, "author");
		if (author === preferredAuthor()) return;
		const temp = path + "." + process.pid;
		writeFileSync(temp, author + "\n", { mode: 0o600, flag: "wx" });
		renameSync(temp, path);
	};
	const personalFile = join(HOME, "config.json");
	const cwd = process.cwd();
	const inputPath = (path: string) => path.startsWith("~/") ? join(homedir(), path.slice(2)) : resolve(cwd, path);
	if (flags.decider && flags["decider-command"]) throw new Error("Choose one of --decider or --decider-command.");
	const requestedBy = flags["decider-command"] ? { command: [flags["decider-command"]] } : flags.decider === "jev" ? defaults().decision.by : flags.decider;
	const requestedFile = flags["key-file"] && inputPath(flags["key-file"]);
	const keep = async (config: Settings, source: string) => {
		if ((requestedBy && JSON.stringify(requestedBy) !== JSON.stringify(config.decision.by)) ||
			(requestedFile && requestedFile !== config.decision.keyFile) || (flags.tracker && flags.tracker !== config.tracker.kind))
			throw new Error(`Those choices differ from the ${source} settings. Update the source or use --force to refresh a machine profile.`);
		if (selected) checkAuthor(config, selected);
		await checkExisting(config);
		remember(selected);
		console.log(`Keeping ${source} settings. Run shepherd doctor in your target repository.`);
	};
	const top = spawnSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" });
	const committed = top.status === 0 && ok("git", "rev-parse", "--verify", "HEAD");
	if (committed) {
		process.chdir(top.stdout.trim());
		const team = loadConfig({ skipMachine: true });
		if (team.teamFile) {
			await keep(team.config, "team and personal");
			return;
		}
	}
	if (existsSync(file) && !flags.force) {
		const layers = [file, personalFile].filter(existsSync).map(path => JSON.parse(readFileSync(path, "utf8")));
		await keep(loadSettings(defaults(), ...layers), "machine and personal");
		return;
	}
	const personal = existsSync(personalFile) ? JSON.parse(readFileSync(personalFile, "utf8")) : {};
	const base = loadSettings(defaults(), personal);
	const config: Record<string, any> = {};
	const installed = Object.keys(base.authors).filter(has);
	let authors = selected ? [selected] : installed.length ? installed : Object.keys(base.authors);
	if (authors.some(name => !Object.hasOwn(base.authors, name))) throw new Error(`Choose a configured author: ${Object.keys(base.authors).join(", ")}`);
	const canReview = (author: string) => (["plan", "diff"] as const).every(stage => Object.values(base[stage].seats)
		.some(seat => seat.family !== base.authors[author] && usable(seat.runner, seat.command)));
	const possible = Object.keys(base.authors).filter(canReview);
	if (!selected && possible.length && !authors.every(canReview)) {
		const author = await ask(`Which agent will write the code? These authors have an independent reviewer available: ${possible.join(", ")}.`, "Run shepherd init --author NAME for your desktop agent.");
		if (!possible.includes(author)) throw new Error("The selected author needs an installed reviewer from another family.");
		authors = [author];
	}
	const reductions: string[] = [];
	for (const stage of ["plan", "diff"] as const) {
		// A personal roster is policy, just like a team roster. doctor checks the selected seats.
		if (["count", "seats", "order"].some(k => Object.hasOwn(personal[stage] ?? {}, k))) continue;
		const seats = Object.entries(base[stage].seats);
		const kept = seats.filter(([, seat]) => usable(seat.runner, seat.command));
		const outside = (author: string) => kept.filter(([, seat]) => seat.family !== base.authors[author]).length;
		const count = Math.min(base[stage].count, ...authors.map(outside));
		const dropped = Object.fromEntries(seats.filter(([name]) => !kept.some(([k]) => k === name)).map(([name]) => [name, null]));
		if (count < 1) throw new Error(`No independent ${stage} reviewer found for ${authors.join(", ")}. Install a reviewer from another model family, configure a command reviewer in ${personalFile}, or select your desktop author with --author NAME.`);
		if (count < base[stage].count) reductions.push(`${stage}: ${count} instead of ${base[stage].count} (${kept.map(([name]) => name).join(", ")})`);
		if (Object.keys(dropped).length || count !== base[stage].count)
			config[stage] = { ...(count !== base[stage].count ? { count: Math.max(1, count) } : {}), ...(Object.keys(dropped).length ? { seats: dropped } : {}) };
	}
	if (personal.decision?.by && requestedBy && JSON.stringify(personal.decision.by) !== JSON.stringify(requestedBy)) throw new Error(`The decider is set in ${personalFile}. Update it there.`);
	if (personal.decision?.keyFile && requestedFile && personal.decision.keyFile !== requestedFile) throw new Error(`The decision key file is set in ${personalFile}. Update it there.`);
	let keyFile = requestedFile ?? base.decision.keyFile;
	let by: Settings["decision"]["by"] | undefined = personal.decision?.by ?? requestedBy;
	if (!by) {
		const [jev, openai] = await Promise.all([readKey("TYPESAFE_API_KEY", keyFile), readKey("OPENAI_API_KEY", keyFile)]);
		if (jev && !openai) by = base.decision.by;
		else by = await ask(`Who should decide after two failed reviews? ${openai ? "An OpenAI key was found. " : ""}Enter jev, a gpt- model name, command, or owner.`,
			"Run shepherd init --decider NAME or --decider-command PROGRAM. For Jev, you can add --key-file PATH.");
	}
	if (by === "jev") by = defaults().decision.by;
	if (by === "command") by = { command: [await ask("Which program should Shepherd call?", "Use --decider-command PROGRAM.")] };
	loadSettings(base, { decision: { by } });
	if (flags["key-file"] && (typeof by !== "string" || by === "owner")) throw new Error("--key-file needs a hosted decision model.");
	if (typeof by !== "string") {
		if (!has(by.command[0])) throw new Error("The configured decision program is unavailable. Install it or give its executable path.");
	} else if (by !== "owner") {
		if (!await decisionKey(by, keyFile)) {
			const name = decisionKeyName(by);
			if (keyFile) throw new Error(`The configured key file or environment must contain ${name}. Run shepherd init again after setting it.`);
			keyFile = inputPath(await ask(`Which env file contains ${name}? Enter its path. Keep the key itself private.`, `Set ${name}, or run shepherd init --decider ${by} --key-file PATH.`));
			if (!await decisionKey(by, keyFile)) throw new Error(`The chosen file does not contain ${name}.`);
		}
	}
	if (flags["key-file"] && (!existsSync(keyFile!) || !statSync(keyFile!).isFile())) throw new Error("--key-file needs an existing env file.");
	if (!personal.decision?.by) config.decision = { by };
	if (keyFile && !personal.decision?.keyFile) config.decision = { ...config.decision, keyFile };
	if (base.simplify && !ponytail()) config.simplify = null;
	if (personal.tracker?.kind && flags.tracker && flags.tracker !== personal.tracker.kind) throw new Error(`The tracker is set in ${personalFile}. Update it there.`);
	let tracker = personal.tracker?.kind ?? flags.tracker;
	const linear = !!(await readKey("LINEAR_API_KEY"));
	const github = !tracker && top.status === 0 && githubIssues(base);
	if (!tracker) tracker = linear !== github ? (linear ? "linear" : "github") : await ask("Where do you keep tickets? Enter github or linear.", "Run shepherd init with --tracker github or --tracker linear.");
	if (!personal.tracker?.kind) config.tracker = { kind: tracker };
	if (tracker === "linear" && !linear) await requireKey("LINEAR_API_KEY");
	if (reductions.length && !flags["accept-reviewers"]) {
		const answer = await ask(`Installed reviewers allow ${reductions.join("; ")}. Use these counts? Enter yes to accept.`, "Install the other reviewers or pass --accept-reviewers to use the detected counts.");
		if (answer.toLowerCase() !== "yes") throw new Error("No settings saved. Install more reviewers or configure your own seats before retrying.");
	}
	const effective = loadSettings(defaults(), config, personal);
	if (authors.length === 1) checkAuthor(effective, authors[0]);
	mkdirSync(HOME, { recursive: true });
	const temp = `${file}.${process.pid}.tmp`;
	writeFileSync(temp, JSON.stringify(config, null, "\t") + "\n", { flag: "wx", mode: 0o600 });
	try {
		if (flags.force) renameSync(temp, file);
		else linkSync(temp, file);
	} finally {
		if (existsSync(temp)) unlinkSync(temp);
	}
	remember(authors.length === 1 ? authors[0] : undefined);
	console.log(`Saved ${file}. Review decisions: ${typeof by === "string" ? by : "custom command"}. Tickets: ${tracker}. Run shepherd doctor in your target repository.`);
}

function checkAuthor(config: Settings, author: string) {
	for (const stage of ["plan", "diff"] as const) {
		const seats = expectedSeats(config, stage, author);
		if (!Array.isArray(seats)) throw new Error(seats.error);
		for (const name of seats) {
			const seat = config[stage].seats[name];
			if (!usable(seat.runner, seat.command)) throw new Error(`Install ${cliOf(seat.runner, seat.command)} for ${author}'s ${stage} review or choose a different author.`);
		}
	}
}

async function checkExisting(config: Settings) {
	const { by, keyFile } = config.decision;
	if (typeof by === "object" && !has(by.command[0])) throw new Error("Install the configured decision program, then rerun shepherd init.");
	if (typeof by === "string" && by !== "owner") await requireKey(decisionKeyName(by), keyFile);
	if (config.tracker.kind === "linear") await requireKey("LINEAR_API_KEY");
}

async function requireKey(name: string, file?: string) {
	if (await readKey(name, file)) return;
	const instruction = `Set ${name} in ${file ?? join(HOME, ".env")} or export it before running shepherd init again.`;
	await ask(`${instruction} If you updated the file, type done to check again.`, "Setup has not changed your settings.");
	if (!await readKey(name, file)) throw new Error(instruction);
}

if (verb === "init") {
	try { await init(rest); }
	catch (error) { console.error(`shepherd: ${error instanceof Error ? error.message : error}`); process.exitCode = 2; }
} else if (verb === "doctor") {
	const author = rest[0] === "--author" && rest.length === 2 ? rest[1] : preferredAuthor();
	if (rest.length && (rest[0] !== "--author" || rest.length !== 2 || !author)) { console.error("usage: shepherd doctor [--author <configured name>]"); process.exit(2); }
	let bad = 0;
	const line = (good: boolean | "warn", what: string, fix = "") => {
		if (good === false) bad++;
		console.log(`${good === true ? "ok  " : good === "warn" ? "note" : "FAIL"} ${what}${good === true || !fix ? "" : `\n     -> ${fix}`}`);
	};
	line(true, `runtime: ${process.versions.bun ? `Bun ${process.versions.bun}` : `Node ${process.versions.node}`}`);
	// `git merge-tree --merge-base`, which carries an approval across a rebase, arrived in Git 2.40.
	const gitVersion = spawnSync("git", ["--version"], { encoding: "utf8" }).stdout?.match(/(\d+)\.(\d+)/);
	const gitOk = !!gitVersion && (+gitVersion[1] > 2 || (+gitVersion[1] === 2 && +gitVersion[2] >= 40));
	line(gitOk, `git ${gitVersion ? gitVersion[0] : "(not found)"}`, "install Git 2.40 or newer");
	line(has("gh"), "GitHub CLI", "install the GitHub CLI");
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
			const targets = githubTargets(config);
			const selectedHost = targets.repository && githubEnv(targets.repository).GH_HOST;
			const signedIn = selectedHost && ok("gh", "auth", "status", "--hostname", selectedHost);
			if (selectedHost) line(!!signedIn, `gh, signed in to ${selectedHost}`, `run gh auth login --hostname ${selectedHost}`);
			const repo = signedIn && targets.repository && spawnSync("gh", ["repo", "view", targets.repository, "--json", "nameWithOwner,hasIssuesEnabled"], { env: githubEnv(targets.repository), encoding: "utf8", timeout: 10_000 });
			const target = repo && repo.status === 0 ? JSON.parse(repo.stdout) : undefined;
			line(!!target?.nameWithOwner && target.nameWithOwner.toLowerCase() === targets.repository?.split("/").slice(-2).join("/").toLowerCase(), `GitHub repository${target?.nameWithOwner ? " " + target.nameWithOwner : ""}`, "set github.repository or a GitHub base remote, and give gh access");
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
				const name = decisionKeyName(by);
				const key = await decisionKey(by, config.decision.keyFile);
				line(!!key, `decider ${by} credential configured`, `set ${name} for automatic decisions, or explicitly choose "owner"`);
			} else if (typeof by === "string") line(true, "decider: you");
			else line(has(by.command[0]), `decider: ${by.command[0]}`, "install the configured decision command");
			if (config.simplify) line(ponytail() ? true : "warn", `simplicity pass: ${config.simplify.skill ?? config.simplify.line}`, 'the Ponytail plugin was not found; do the pass by hand, or turn it off: "simplify": null');
			if (config.tracker.kind === "linear") line(!!(await readKey("LINEAR_API_KEY")), "tracker: Linear", 'set LINEAR_API_KEY, or use GitHub Issues: "tracker": {"kind": "github"}');
			else line((targets.issueRepository === targets.repository ? target?.hasIssuesEnabled === true : githubIssues(config)), `tracker: GitHub Issues (${targets.issueRepository ?? "choose a repository"})`, "enable Issues on the target repository or configure Linear");
			const checks = config.precheck;
			if (testManager) line(has(testManager), `package test command: ${testManager} run test`, `install ${testManager} or configure the team's precheck`);
			line(!!(checks.steps.length || checks.tests || checks.ciOnly), checks.ciOnly ? "precheck: CI only (a passing check is required on the PR head)" : `precheck: ${[...checks.steps.map(s => s.name), ...(checks.tests ? ["tests"] : [])].join(", ") || "none"}`, "configure precheck.steps, precheck.tests, or explicitly choose precheck.ciOnly");
			for (const [stage, skills] of Object.entries(config.hooks)) if (skills.length) line(true, `${stage} skills: ${skills.join(", ")}`);
		} catch (error) {
			line(false, `settings: ${error instanceof Error ? error.message : error}`);
		}
	}
	console.log(bad ? `\n${bad} problem${bad === 1 ? "" : "s"} to fix.` : `\nSetup checks passed. In your agent: ${author === "codex" ? "$shepherd" : "/Shepherd"} <ticket>. The first review verifies access.`);
	process.exit(bad ? 1 : 0);
} else {
	console.error("usage: shepherd doctor | shepherd init [--force]");
	process.exit(2);
}
