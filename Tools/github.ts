// Resolve the GitHub identities once for a command. Local Git operations never need a host.
import { spawnSync } from "node:child_process";
import type { Settings } from "./roster.ts";

export const repoName = (value: unknown): value is string =>
	typeof value === "string" && /^(?:[a-z0-9.-]+(?::\d+)?\/)?[\w.-]+\/[\w.-]+$/i.test(value) &&
	value.split("/").every(part => part !== "." && part !== "..");

function fromRemote(remote: string, push = false): string | undefined {
	if (!remote) return;
	const result = spawnSync("git", ["remote", "get-url", ...(push ? ["--push"] : []), "--", remote], { encoding: "utf8" });
	if (result.status !== 0) return;
	const raw = result.stdout.trim();
	const scp = raw.match(/^(?:[\w.-]+@)?([\w.-]+):([\w.-]+\/[\w.-]+)$/);
	let host: string, path: string;
	if (scp) [, host, path] = scp;
	else {
		try {
			const url = new URL(raw);
			if (!["https:", "http:", "ssh:", "git:"].includes(url.protocol)) return;
			host = url.protocol === "ssh:" ? url.hostname : url.host;
			path = url.pathname.slice(1);
		} catch { return; }
	}
	path = path.replace(/\/$/, "").replace(/\.git$/, "");
	if (path.split("/").length !== 2 || !repoName(path)) return;
	return ["github.com", "ssh.github.com"].includes(host.toLowerCase()) ? path : host.toLowerCase() + "/" + path;
}

export function githubTargets(config: Settings) {
	const base = fromRemote(config.remote);
	const configured = config.github?.repository?.replace(/^github\.com\//i, "");
	const publicBase = base && base.split("/").length === 2;
	if (base && configured && (publicBase || configured.split("/")[0].toLowerCase() === base.split("/")[0].toLowerCase()) && configured.toLowerCase() !== base.toLowerCase())
		throw new Error(`Your Git base points to ${base}, but github.repository is ${configured}. Choose the intended base remote before continuing.`);
	const repo = configured ?? base;
	const pushRemote = config.github?.pushRemote ?? (spawnSync("git", ["config", "remote.pushDefault"], { encoding: "utf8" }).stdout.trim() || config.remote);
	return { repository: repo, issueRepository: config.github?.issueRepository ?? repo, pushRemote, pushRepository: fromRemote(pushRemote, true) };
}

export function githubEnv(repo: string | undefined): NodeJS.ProcessEnv {
	if (!repo || !repoName(repo)) throw new Error("Which GitHub repository is this? Set github.repository to owner/repo in Shepherd settings, or configure a GitHub base remote.");
	const parts = repo.split("/");
	return { ...process.env, GH_REPO: repo, GH_HOST: parts.length === 3 ? parts[0] : "github.com" };
}
