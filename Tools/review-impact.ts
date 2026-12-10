import { spawnSync } from "node:child_process";
import { basename } from "node:path";
import { changedNames, rebaseImpact } from "./roster.ts";

export function upstreamReview(
	oldBase: string,
	base: string,
	reviewed: string,
	candidate: string,
	planDoc: (file: string) => boolean,
	candidateBase = base,
) {
	const readGit = (args: string[]) =>
		spawnSync("git", args, { encoding: "utf8", maxBuffer: 512 * 1024, timeout: 10_000 });
	const names = (a: string, b: string) => {
		const r = readGit(["diff", "--name-only", "--no-renames", "-z", a, b]);
		return r.status === 0 ? r.stdout.split("\0").filter(Boolean) : undefined;
	};
	const upstream = names(oldBase, base);
	const prior = names(oldBase, reviewed);
	const current = names(candidateBase, candidate);
	const own = new Set([...(prior ?? []), ...(current ?? [])]);
	const overlap = upstream?.filter((path) => own.has(path)) ?? [];
	const range = `${oldBase}..${base}`;
	const impact =
		upstream && prior && current
			? rebaseImpact(
					upstream,
					[...own],
					() =>
						[...new Set([oldBase, base, reviewed, candidate])].every(
							(tree) =>
								readGit([
									"grep",
									"-q",
									"-F",
									...upstream.flatMap((path) => ["-e", basename(path)]),
									tree,
									"--",
									...upstream.map(path => ":(exclude,literal)" + path),
								]).status === 1,
						),
					(path) => {
						if (readGit(["diff", "--quiet", "-w", oldBase, base, "--", path]).status !== 0)
							return false;
						const excerpt = readGit([
							"diff",
							"--no-ext-diff",
							"--no-textconv",
							oldBase,
							base,
							"--",
							path,
						]);
						return (
							excerpt.status === 0 && excerpt.stdout.length <= 3000 / Math.max(1, overlap.length)
						);
					},
					planDoc,
				)
			: "full";
	const summary = `upstream ${range}: ${impact}; ${upstream?.length ?? "unknown"} upstream paths; direct overlap ${overlap.length}: ${
		overlap
			.slice(0, 12)
			.map((p) => JSON.stringify(p))
			.join(", ") || "none identified"
	}`;
	return { impact, summary, range, overlap };
}

export function upstreamContext(move: ReturnType<typeof upstreamReview>, tree: string) {
	const paths = move.overlap.slice(0, 12);
	const command = [
		"diff",
		"--no-ext-diff",
		"--no-textconv",
		"--no-renames",
		"-U2",
		move.range,
		"--",
		...paths.map(path => ":(literal)" + path),
	];
	const patch = paths.length
		? spawnSync("git", command, { encoding: "utf8", maxBuffer: 256 * 1024, timeout: 10_000 })
		: undefined;
	const snippet = patch?.status === 0 ? patch.stdout : "";
	const names = changedNames(snippet).slice(0, 12);
	const callers = names.map((name) => {
		const hit = spawnSync("git", ["grep", "-l", "-w", "-e", name, tree, "--", ":(exclude)*.md"], {
			encoding: "utf8",
			maxBuffer: 128 * 1024,
			timeout: 10_000,
		});
		return hit.status === 0
			? `${name}: ${hit.stdout.trim().split("\n").slice(0, 6).join(", ")}`
			: `${name}: inspect callers in the full tree`;
	});
	return [
		move.summary,
		`Inspect git diff ${move.range} for upstream changes and trace affected callers, including indirect dependencies. This excerpt is bounded.`,
		snippet.slice(0, 6000),
		callers.join("\n").slice(0, 3000),
	].join("\n");
}
