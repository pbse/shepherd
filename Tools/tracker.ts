#!/usr/bin/env bun
// Shepherd's ticket tracker (settings: tracker): the few things a run does to a ticket, on Linear or on GitHub Issues.
//   bun <skill>/Tools/tracker.ts issue <ID>                  the ticket as JSON: identifier, title, description, url, state,
//                                                            assignee, labels, comments (newest first), relations
//   bun <skill>/Tools/tracker.ts comment <ID> <body-file>
//   bun <skill>/Tools/tracker.ts state <ID> <started|review|done>
//   bun <skill>/Tools/tracker.ts assign <ID>                 to the signed-in user
//   bun <skill>/Tools/tracker.ts create <title> <body-file> [--label <name>] [--team <key>]
// Linear uses Shepherd's credential lookup; GitHub Issues uses gh.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { githubEnv, githubTargets } from "./github.ts";
import { loadConfig, readKey } from "./config.ts";

function die(why: string): never {
	console.error(`tracker: ${why}`);
	process.exit(1);
}
const [verb, ...rest] = process.argv.slice(2);
const flag = (name: string) => (rest.includes(name) ? rest[rest.indexOf(name) + 1] : undefined);
const top = spawnSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" });
if (top.status !== 0) die("run it inside the repository");
process.chdir(top.stdout.trim());
// A settings or destination problem is one line with its fix, like the gate's refusals.
const { tracker, target } = (() => {
	try {
		const config = loadConfig().config;
		return { tracker: config.tracker, target: config.tracker.kind === "github" ? githubEnv(githubTargets(config).issueRepository) : undefined };
	} catch (error) {
		return die(error instanceof Error ? error.message : String(error));
	}
})();
const body = (file: string | undefined) => (file && existsSync(file) ? readFileSync(file, "utf8") : die(`no body file ${file ?? ""}`));
const stateName = (key: string) => tracker.states[key as keyof typeof tracker.states] ?? die("the state is started, review or done");

async function linear(query: string, variables: object = {}) {
	const key = await readKey("LINEAR_API_KEY");
	if (!key) die("Set LINEAR_API_KEY in the environment, the main checkout's .env, or Shepherd's machine .env.");
	const reply = await fetch("https://api.linear.app/graphql", {
		method: "POST",
		headers: { Authorization: key, "Content-Type": "application/json" },
		body: JSON.stringify({ query, variables }),
		signal: AbortSignal.timeout(30_000),
	});
	const json: any = await reply.json().catch(() => ({}));
	if (!reply.ok || json.errors) die(`Linear: ${json.errors?.[0]?.message ?? `HTTP ${reply.status}`}`);
	return json.data;
}
const ISSUE = `id identifier title description url state { name } assignee { name } labels { nodes { name } } team { id states { nodes { id name } } }
	comments(first: 100) { nodes { body createdAt user { name } } pageInfo { hasNextPage endCursor } }
	relations { nodes { type relatedIssue { identifier title state { name } } } }
	inverseRelations { nodes { type issue { identifier title state { name } } } }`;
// The whole thread: a long ticket's newest comments are the ones that settle its scope, so every page is read.
async function linearIssue(id: string) {
	const issue = (await linear(`query($id: String!) { issue(id: $id) { ${ISSUE} } }`, { id })).issue ?? die(`no issue ${id}`);
	for (let page = issue.comments.pageInfo; page.hasNextPage; ) {
		const more = (await linear("query($id: String!, $after: String) { issue(id: $id) { comments(first: 100, after: $after) { nodes { body createdAt user { name } } pageInfo { hasNextPage endCursor } } } }", { id, after: page.endCursor })).issue.comments;
		issue.comments.nodes.push(...more.nodes);
		page = more.pageInfo;
	}
	return issue;
}

const gh = (...args: string[]) => {
	const r = spawnSync("gh", args, { env: target, encoding: "utf8", timeout: 30_000 });
	return r.status === 0 ? r.stdout.trim() : die(`gh ${args.slice(0, 3).join(" ")}: ${(r.stderr || r.error?.message || "").trim()}`);
};
const number = (id: string) => id.match(/^(?:#|gh-)?(\d+)$/i)?.[1] ?? die(`${id} is not a GitHub issue number`);

const commands: Record<string, () => Promise<void>> = {
	async issue() {
		const [id] = rest;
		if (!id) die("usage: tracker.ts issue <ID>");
		if (tracker.kind === "linear") {
			const i = await linearIssue(id);
			const related = [
				...i.relations.nodes.map((r: any) => ({ type: r.type, ...r.relatedIssue })),
				...i.inverseRelations.nodes.map((r: any) => ({ type: `${r.type} (inverse)`, ...r.issue })),
			].map((r) => ({ type: r.type, identifier: r.identifier, title: r.title, state: r.state?.name }));
			console.log(JSON.stringify({
				identifier: i.identifier, title: i.title, description: i.description ?? "", url: i.url, state: { name: i.state?.name }, assignee: i.assignee?.name ?? null,
				labels: i.labels.nodes.map((l: any) => l.name),
				comments: i.comments.nodes.map((c: any) => ({ author: c.user?.name ?? null, createdAt: c.createdAt, body: c.body })).sort((a: any, b: any) => b.createdAt.localeCompare(a.createdAt)),
				relations: related,
			}, null, 2));
			return;
		}
		const i = JSON.parse(gh("issue", "view", number(id), "--json", "number,title,body,url,state,assignees,labels,comments"));
		const labels: string[] = i.labels.map((l: any) => l.name);
		// GitHub has open and closed only, so the settings' started and review states are labels.
		const state = i.state === "CLOSED" ? tracker.states.done : ([tracker.states.review, tracker.states.started].find((s) => labels.includes(s)) ?? "Open");
		console.log(JSON.stringify({
			identifier: `#${i.number}`, title: i.title, description: i.body ?? "", url: i.url, state: { name: state }, assignee: i.assignees[0]?.login ?? null, labels,
			comments: i.comments.map((c: any) => ({ author: c.author?.login ?? null, createdAt: c.createdAt, body: c.body })).sort((a: any, b: any) => b.createdAt.localeCompare(a.createdAt)),
			relations: [],
		}, null, 2));
	},
	async comment() {
		const [id, file] = rest;
		if (!id) die("usage: tracker.ts comment <ID> <body-file>");
		if (tracker.kind === "github") return console.log(gh("issue", "comment", number(id), "--body-file", (body(file), file)));
		const i = await linearIssue(id);
		const made = await linear("mutation($input: CommentCreateInput!) { commentCreate(input: $input) { comment { url } } }", { input: { issueId: i.id, body: body(file) } });
		console.log(made.commentCreate.comment.url);
	},
	async state() {
		const [id, key] = rest;
		if (!id || !key) die("usage: tracker.ts state <ID> <started|review|done>");
		const name = stateName(key);
		if (tracker.kind === "github") {
			const n = number(id);
			if (key === "done") return console.log(gh("issue", "close", n));
			gh("label", "create", name, "--force");
			const other = key === "started" ? tracker.states.review : tracker.states.started;
			spawnSync("gh", ["issue", "edit", n, "--remove-label", other], { env: target, stdio: "ignore", timeout: 30_000 });
			return console.log(gh("issue", "edit", n, "--add-label", name));
		}
		const i = await linearIssue(id);
		const state = i.team.states.nodes.find((s: any) => s.name === name) ?? die(`${i.identifier}'s team has no state "${name}" (settings: tracker.states)`);
		await linear("mutation($id: String!, $input: IssueUpdateInput!) { issueUpdate(id: $id, input: $input) { success } }", { id: i.id, input: { stateId: state.id } });
		console.log(`${i.identifier}: ${name}`);
	},
	async assign() {
		const [id] = rest;
		if (!id) die("usage: tracker.ts assign <ID>");
		if (tracker.kind === "github") return console.log(gh("issue", "edit", number(id), "--add-assignee", "@me"));
		const i = await linearIssue(id);
		const { viewer } = await linear("{ viewer { id name } }");
		await linear("mutation($id: String!, $input: IssueUpdateInput!) { issueUpdate(id: $id, input: $input) { success } }", { id: i.id, input: { assigneeId: viewer.id } });
		console.log(`${i.identifier}: assigned to ${viewer.name}`);
	},
	async create() {
		const [title, file] = rest;
		if (!title || title.startsWith("--")) die("usage: tracker.ts create <title> <body-file> [--label <name>] [--team <key>]");
		const label = flag("--label");
		if (tracker.kind === "github") return console.log(gh("issue", "create", "--title", title, "--body-file", (body(file), file), ...(label ? ["--label", label] : [])));
		const key = flag("--team") ?? die("Linear needs --team <key>");
		const team = (await linear("query($key: String!) { teams(filter: { key: { eq: $key } }) { nodes { id labels { nodes { id name } } } } }", { key })).teams.nodes[0] ?? die(`no team ${key}`);
		const labelId = label ? (team.labels.nodes.find((l: any) => l.name === label)?.id ?? die(`team ${key} has no label "${label}"`)) : undefined;
		const made = await linear("mutation($input: IssueCreateInput!) { issueCreate(input: $input) { issue { identifier url } } }", {
			input: { teamId: team.id, title, description: body(file), ...(labelId ? { labelIds: [labelId] } : {}) },
		});
		console.log(`${made.issueCreate.issue.identifier} ${made.issueCreate.issue.url}`);
	},
};
try {
	await (commands[verb] ?? (() => die("usage: tracker.ts <issue|comment|state|assign|create> ...")))();
} catch (error) {
	// A failed request (no network, a timeout) names itself, without a stack trace.
	die(error instanceof Error ? error.message : String(error));
}
