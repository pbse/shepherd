// Shepherd's settings (docs/configuration.md), merged in this order: the shipped defaults; the repository's
// shepherd.config.json as its base branch has it at the fork point; the owner's own file. Nothing is read from the
// working copy, which the change under review can edit, so a change cannot lower its own bar or point the gate at
// another branch's settings. Call it from the worktree root.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, createReadStream, existsSync, mkdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { createInterface } from "node:readline";
import { parseEnv } from "node:util";
import { loadSettings, type Settings } from "./roster.ts";

// The owner's settings (config.json) and the records that outlive a worktree (history.jsonl, reviews/).
export const HOME = process.env.SHEPHERD_HOME ?? join(homedir(), ".shepherd");
export const SKILL_DIR = join(import.meta.dirname, "..");
export const preferredAuthor = () => existsSync(join(HOME, "author")) ? readFileSync(join(HOME, "author"), "utf8").trim() || undefined : undefined;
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

// The review policy in force, as one short hash, and what differs from the shipped defaults. Every receipt carries the
// hash, so settings changed in the middle of a run (a lower bar, a dropped reviewer, a removed check) are refused until
// the round is run again under them, and the pull request shows a policy that is weaker than the defaults.
export function policyOf(config: Settings, defaults: Settings, skillVersions: Record<string, string> = {}): { hash: string; changed: string[] } {
	const view = (s: Settings) => ({
		authors: s.authors,
		...(s.rules.length ? { rules: s.rules } : {}),
		...(s.skill ? { skill: s.skill } : {}),
		plan: { ...s.plan, order: s.plan.order ?? Object.keys(s.plan.seats) },
		diff: { ...s.diff, order: s.diff.order ?? Object.keys(s.diff.seats) },
		decision: s.decision,
		simplify: s.simplify,
		testFiles: s.testFiles,
		generated: s.generated,
		precheck: s.precheck,
		...(Object.values(s.hooks).some(skills => skills.length) ? { hooks: s.hooks } : {}),
	});
	const sorted = (v: unknown): unknown =>
		Array.isArray(v) ? v.map(sorted) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted((v as Record<string, unknown>)[k])])) : v;
	const leaves = (v: unknown, path: string, out = new Map<string, string>()) => {
		if (v && typeof v === "object" && !Array.isArray(v)) for (const [k, x] of Object.entries(v)) leaves(x, path ? `${path}.${k}` : k, out);
		else out.set(path, JSON.stringify(v));
		return out;
	};
	const [now, base] = [config, defaults].map((s) => leaves(sorted({ ...view(s), merge: { maxBehind: s.merge.maxBehind } }), ""));
	// Named to three levels (`plan.seats.codex`), so one changed seat is one entry.
	const changed = [...new Set([...now.keys(), ...base.keys()].filter((k) => now.get(k) !== base.get(k)).map((k) => k.split(".").slice(0, 3).join(".")))];
	const contents = Object.keys(skillVersions).length ? { ...view(config), skillVersions } : view(config);
	return { hash: createHash("sha256").update(JSON.stringify(sorted(contents))).digest("hex").slice(0, 10), changed };
}

export function loadConfig({ skipMachine = false } = {}) {
	const defaultsFile = join(SKILL_DIR, "shepherd.defaults.json");
	const userFile = join(HOME, "config.json");
	const machineFile = join(HOME, "machine.json");
	const defaults = parse(defaultsFile, readFileSync(defaultsFile, "utf8"));
	const user = existsSync(userFile) ? parse(userFile, readFileSync(userFile, "utf8")) : {};
	// A repository with no such remote keeps its base branch locally.
	const refOf = (remote: string, base: string) => (remote && git("remote", "get-url", remote) ? `${remote}/${base}` : base);
	// Where to look first: the owner's file says, else the remote's default branch, else the shipped default.
	const remote: string = user.remote ?? defaults.remote;
	const remoteHead = remote && git("symbolic-ref", "--short", `refs/remotes/${remote}/HEAD`);
	const defaultBase = remoteHead ? remoteHead.slice(remote.length + 1) : defaults.base;
	const start = refOf(remote, user.base ?? defaultBase);
	const at = (ref: string) => {
		const fork = git("merge-base", ref, "HEAD");
		const shown = fork ? spawnSync("git", ["show", `${fork}:${REPO_FILE}`], { encoding: "utf8" }) : undefined;
		const label = `${REPO_FILE} at ${ref} (${fork.slice(0, 10) || "no fork point"})`;
		return { label: shown?.status === 0 ? label : `no ${label}`, present: shown?.status === 0, repo: shown?.status === 0 ? parse(label, shown.stdout) : {}, fork };
	};
	let found = at(start);
	// The default branch's settings may name another base branch (a release branch): its settings are the ones in force.
	const targetRemote = user.remote ?? found.repo.remote ?? defaults.remote;
	const targetBase = user.base ?? found.repo.base ?? defaultBase;
	const named = refOf(targetRemote, targetBase);
	if (named !== start && git("rev-parse", "--verify", "-q", named)) found = at(named);
	if (!found.fork && !git("rev-parse", "--verify", "-q", named)) {
		// With no default branch recorded for the remote, the shipped base name is a guess, and the team file that names the
		// real base cannot be read from it. Say which of the two it is.
		const unrecorded = remote && !remoteHead && git("remote", "get-url", remote);
		throw new Error(`the base branch ${named} does not exist here. ` +
			(unrecorded ? `This checkout has not recorded ${remote}'s default branch: run git remote set-head ${remote} -a and try again. Or ` : "Fetch it, or ") +
			`set "base" and "remote" in ${userFile} ("remote": "" for a local branch).`);
	}
	if (!found.fork) throw new Error(`cannot find a shared commit with ${named}. Fetch the base branch and deepen a shallow clone before running Shepherd.`);
	// A team may rely on defaults by omission. Even an empty committed config takes precedence over machine detection.
	const useMachine = !skipMachine && !found.present && existsSync(machineFile);
	const machine = useMachine ? parse(machineFile, readFileSync(machineFile, "utf8")) : {};
	const config = loadSettings(defaults, machine, { ...found.repo, remote: targetRemote, base: targetBase }, user);
	const baseRef = refOf(config.remote, config.base);
	if (!git("rev-parse", "--verify", "-q", baseRef))
		throw new Error(`the base branch ${baseRef} does not exist here; fetch it, or set "base" and "remote" in ${userFile} ("remote": "" for a local branch)`);
	// Use the team's existing test entry point when nobody chose another check. Never execute it during discovery.
	const choseChecks = [found.repo, user].some(layer => ["steps", "tests", "ciOnly"].some(key => Object.hasOwn(layer.precheck ?? {}, key)));
	let testManager: string | undefined;
	if (!choseChecks) {
		const manifest = git("show", `${found.fork}:package.json`);
		const pkg = manifest ? parse("base package.json", manifest) : undefined;
		if (typeof pkg?.scripts?.test === "string" && pkg.scripts.test.trim() && pkg.scripts.test.trim() !== 'echo "Error: no test specified" && exit 1') {
			const files = git("ls-tree", "--name-only", found.fork, "--", "bun.lock", "bun.lockb", "pnpm-lock.yaml", "yarn.lock", "package-lock.json", "npm-shrinkwrap.json").split("\n").filter(Boolean);
			const managers = new Set<string>(files.map(f => f.startsWith("bun.") ? "bun" : f.startsWith("pnpm") ? "pnpm" : f === "yarn.lock" ? "yarn" : "npm"));
			const declared = typeof pkg.packageManager === "string" && /^(bun|npm|pnpm|yarn)@[^\s]+$/.exec(pkg.packageManager)?.[1];
			if (declared) managers.add(declared);
			if (managers.size <= 1 && (pkg.packageManager === undefined || declared)) {
				testManager = [...managers][0] ?? "npm";
				config.precheck.steps = [{ name: "package test", run: `${testManager} run test` }];
			}
		}
	}
	const hookFiles: Record<string, { source: string; instructions?: string }> = Object.create(null);
	const versions: Record<string, string> = Object.create(null);
	const paths = [...new Set(Object.values(config.hooks).flat())];
	const repoPaths = [...new Set([...paths.filter(path => !path.startsWith("~/")), ...config.rules])];
	for (const path of config.rules) {
		if (path.startsWith("/") || path.split("/").some(part => !part || part === "." || part === ".."))
			throw new Error("Reviewer rules must name files relative to the repository root.");
	}
	// One lightweight lookup of blob IDs for all repository skills. Read the body only when the agent needs it.
	const entries = repoPaths.length ? git("--literal-pathspecs", "ls-tree", "-lz", found.fork, "--", ...repoPaths).split("\0") : [];
	const blobs = new Map(entries.map(entry => {
		const tab = entry.indexOf("\t");
		const meta = entry.slice(0, tab), path = entry.slice(tab + 1);
		return [path, meta.trim().split(/\s+/)];
	}));
	for (const path of config.rules) {
		const [mode, type, oid, size] = blobs.get(path) ?? [];
		if (!["100644", "100755"].includes(mode) || type !== "blob" || !(Number(size) > 0))
			throw new Error(`Reviewer rule ${path} needs a nonempty regular file on the base branch.`);
		versions[path] = oid;
	}
	for (const path of paths) {
		if (path.startsWith("~/")) {
			const source = realpathSync(join(homedir(), path.slice(2)));
			const rel = relative(git("rev-parse", "--show-toplevel"), source);
			if (!rel.startsWith("../") && !isAbsolute(rel)) throw new Error(`hook ${path} points into this checkout. Use its repository path so the gate can pin it to the base.`);
			const instructions = readFileSync(source, "utf8");
			if (!instructions.trim()) throw new Error(`hook ${path} has no instructions`);
			hookFiles[path] = { source, instructions };
			versions[path] = createHash("sha256").update(instructions).digest("hex");
		} else {
			const [mode, type, oid, size] = blobs.get(path) ?? [];
			if (!["100644", "100755"].includes(mode) || type !== "blob" || !(Number(size) > 0)) throw new Error(`hook ${path} needs a nonempty regular SKILL.md file on the base branch`);
			hookFiles[path] = { source: `${found.fork}:${path}` };
			versions[path] = oid;
		}
	}
	return { files: [defaultsFile, ...(useMachine ? [machineFile] : []), found.label, ...(existsSync(userFile) ? [userFile] : [])], teamFile: found.present, config, baseRef, ruleBlobs: Object.fromEntries(config.rules.map(path => [path, versions[path]])), hookFiles, testManager,
		policy: policyOf(config, loadSettings(defaults), versions) };
}

// Working files (manifests, logs) stay out of every tree a round fingerprints and precheck checks: the settings' tmpDir
// is ignored through the repository's own exclude file, which every worktree shares.
export function ignoreTmp(tmpDir: string) {
	if (spawnSync("git", ["check-ignore", "-q", join(tmpDir, "x")]).status === 0) return;
	const info = join(git("rev-parse", "--path-format=absolute", "--git-common-dir"), "info");
	mkdirSync(info, { recursive: true });
	appendFileSync(join(info, "exclude"), `\n${tmpDir.replace(/\/+$/, "")}/\n`);
}

async function keyFromFile(name: string, envFile: string): Promise<string | undefined> {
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

// An explicit key file pins the source after the environment. With no pin, prefer the target repository to the machine.
export async function readKey(name: string, keyFile?: string): Promise<string | undefined> {
	if (process.env[name]?.trim()) return process.env[name]?.trim();
	const common = git("rev-parse", "--path-format=absolute", "--git-common-dir");
	const repo = common && dirname(common);
	const files = keyFile
		? [isAbsolute(keyFile) ? keyFile : repo && resolve(repo, keyFile)]
		: [repo && join(repo, ".env"), join(HOME, ".env")];
	for (const file of files) {
		if (!file || !statSync(file, { throwIfNoEntry: false })?.isFile()) continue;
		const value = await keyFromFile(name, file);
		if (value) return value;
	}
}
