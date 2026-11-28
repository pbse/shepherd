// Shepherd's settings (README, Configuration), merged in this order: the shipped defaults; the repository's
// shepherd.config.json as its base branch has it at the fork point, so a change cannot lower its own bar; the user's own
// file. Call it from the worktree root.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { loadSettings, type Settings } from "./roster.ts";

// The user's settings (config.json) and the records that outlive a worktree (history.jsonl, reviews/, ci-failures.json).
export const HOME = process.env.SHEPHERD_HOME ?? join(homedir(), ".shepherd");
export const SKILL_DIR = join(import.meta.dir, "..");
const REPO_FILE = "shepherd.config.json";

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
	// Only where the base branch lives is read from the working copy; every other repository setting is the fork point's.
	const local = existsSync(REPO_FILE) ? parse(REPO_FILE, readFileSync(REPO_FILE, "utf8")) : {};
	const pick = (key: string): string => user[key] ?? local[key] ?? defaults[key];
	const ref = pick("remote") ? `${pick("remote")}/${pick("base")}` : pick("base");
	const fork = spawnSync("git", ["merge-base", ref, "HEAD"], { encoding: "utf8" }).stdout.trim();
	const shown = fork ? spawnSync("git", ["show", `${fork}:${REPO_FILE}`], { encoding: "utf8" }) : undefined;
	const at = `${REPO_FILE} at ${ref} (${fork.slice(0, 10) || "no fork point"})`;
	const repo = shown?.status === 0 ? parse(at, shown.stdout) : {};
	const files = [defaultsFile, shown?.status === 0 ? at : `no ${at}${existsSync(REPO_FILE) ? "; the working copy's is not read until it is on the base branch" : ""}`, ...(existsSync(userFile) ? [userFile] : [])];
	const config = loadSettings(defaults, repo, user);
	return { files, config, baseRef: config.remote ? `${config.remote}/${config.base}` : config.base };
}
