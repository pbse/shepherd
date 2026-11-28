// Shepherd's settings (docs/configuration.md), merged in this order: the shipped defaults; the repository's
// shepherd.config.json as its base branch has it at the fork point; the owner's own file. Nothing is read from the
// working copy, which the change under review can edit, so a change cannot lower its own bar or point the gate at
// another branch's settings. Call it from the worktree root.
import { spawnSync } from "node:child_process";
import { appendFileSync, createReadStream, existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { parseEnv } from "node:util";
import { loadSettings, type Settings } from "./roster.ts";

// The owner's settings (config.json) and the records that outlive a worktree (history.jsonl, reviews/).
export const HOME = process.env.SHEPHERD_HOME ?? join(homedir(), ".shepherd");
export const SKILL_DIR = join(import.meta.dir, "..");
const REPO_FILE = "shepherd.config.json";

const git = (...args: string[]) => {
	const r = spawnSync("git", args, { encoding: "utf8" });
	return r.status === 0 ? r.stdout.trim() : "";
};
const parse = (file: string, text: string) => {
	try {
		return JSON.parse(text);
	} catch (error) {
		throw new Error(`${file}: ${error instanceof Error ? error.message : error}`);
	}
};

export function loadConfig(): { files: string[]; config: Settings; baseRef: string } {
	const defaultsFile = join(SKILL_DIR, "shepherd.defaults.json");
	const userFile = join(HOME, "config.json");
	const defaults = parse(defaultsFile, readFileSync(defaultsFile, "utf8"));
	const user = existsSync(userFile) ? parse(userFile, readFileSync(userFile, "utf8")) : {};
	// A repository with no such remote keeps its base branch locally.
	const refOf = (remote: string, base: string) => (remote && git("remote", "get-url", remote) ? `${remote}/${base}` : base);
	// Where to look first: the owner's file says, else the remote's default branch, else the shipped default.
	const remote: string = user.remote ?? defaults.remote;
	const start = user.base ? refOf(remote, user.base) : git("symbolic-ref", "--short", `refs/remotes/${remote}/HEAD`) || refOf(remote, defaults.base);
	const at = (ref: string) => {
		const fork = git("merge-base", ref, "HEAD");
		const shown = fork ? spawnSync("git", ["show", `${fork}:${REPO_FILE}`], { encoding: "utf8" }) : undefined;
		const label = `${REPO_FILE} at ${ref} (${fork.slice(0, 10) || "no fork point"})`;
		return shown?.status === 0 ? { label, repo: parse(label, shown.stdout) } : { label: `no ${label}`, repo: {} };
	};
	let found = at(start);
	// The default branch's settings may name another base branch (a release branch): its settings are the ones in force.
	const named = refOf(user.remote ?? found.repo.remote ?? defaults.remote, user.base ?? found.repo.base ?? defaults.base);
	if (named !== start && git("rev-parse", "--verify", "-q", named)) found = at(named);
	const config = loadSettings(defaults, found.repo, user);
	const baseRef = refOf(config.remote, config.base);
	if (!git("rev-parse", "--verify", "-q", baseRef))
		throw new Error(`the base branch ${baseRef} does not exist here; fetch it, or set "base" and "remote" in ${userFile} ("remote": "" for a local branch)`);
	return { files: [defaultsFile, found.label, ...(existsSync(userFile) ? [userFile] : [])], config, baseRef };
}

// Working files (manifests, logs) stay out of every tree a round fingerprints and precheck checks: the settings' tmpDir
// is ignored through the repository's own exclude file, which every worktree shares.
export function ignoreTmp(tmpDir: string) {
	if (spawnSync("git", ["check-ignore", "-q", join(tmpDir, "x")]).status === 0) return;
	const info = join(git("rev-parse", "--path-format=absolute", "--git-common-dir"), "info");
	mkdirSync(info, { recursive: true });
	appendFileSync(join(info, "exclude"), `\n${tmpDir.replace(/\/+$/, "")}/\n`);
}

// A key from the environment, else from an env-format file: a new worktree has no .env of its own, the main checkout does.
export async function readKey(name: string, envFile: string): Promise<string | undefined> {
	if (process.env[name]?.trim()) return process.env[name]?.trim();
	if (!existsSync(envFile)) return undefined;
	const input = createReadStream(envFile);
	const lines = createInterface({ input, crlfDelay: Infinity });
	try {
		for await (const line of lines) {
			if (new RegExp(`^(?:export\\s+)?${name}\\s*=`).test(line.trimStart())) return parseEnv(line)[name]?.trim();
		}
	} finally {
		lines.close();
		input.destroy();
	}
}
// The main checkout, where the repository's .env lives.
export const mainCheckout = () => join(git("rev-parse", "--path-format=absolute", "--git-common-dir"), "..");
