# Configuration

Settings merge in this order, each a subset of the same JSON shape:

1. `shepherd.defaults.json` in this repository, the defaults;
2. `shepherd.config.json` at your repository's root, **as your base branch has it at the fork point**. Commit it to the base branch; an edit in a feature branch is reviewed like any other change and takes effect once merged. The base branch itself is found from your own file, else from the remote's default branch, never from the working copy;
3. `~/.shepherd/config.json`, yours alone.

An unknown key or an invalid value is refused with its path. `shepherd gate settings` prints the result, `shepherd gate roster` who would review, and `shepherd doctor` what is missing. `shepherd init` writes a first `~/.shepherd/config.json` for the reviewer tools this machine has.

The settings that shape a review (reviewers, the bar, the decider, the checks, what may change after review) are hashed into one **policy**. Every round records it. If the policy in force changes during a run, the next step refuses until the round is run again, and each pull request lists what differs from the defaults.

| Setting | Default | What it does |
|---|---|---|
| `base`, `remote` | `main`, `origin` | The branch changes merge into. `"remote": ""` uses a local branch. |
| `plansDir` | `docs/plans` | Where the plan file is written and shipped. |
| `tmpDir` | `.shepherd/tmp` | Working files; the gate keeps it ignored. |
| `rules` | `[]` | Files every run and every reviewer reads, for example `["CONTRIBUTING.md", "REVIEW.md"]`. |
| `authors` | `{"claude": "anthropic", "codex": "openai"}` | Who may orchestrate and write, and each one's model family. |
| `plan`, `diff` | two reviewers each | `count`, optional `order`, and `seats`. `plan.bar` is the score each reviewer must give (38 of 40). |
| `decision` | Jev, after 2, ceiling 5 | Who decides after failed rounds, and when. |
| `simplify` | Ponytail | The simplicity pass each round requires; `null` turns it off. |
| `tracker` | Linear | `kind`: `linear` or `github`; `states`: your names for started, review and done. |
| `workspace` | `git worktree` | `create` and `remove` commands, with `{name}`, `{branch}`, `{path}`, `{baseRef}`, `{main}`. Add your install step here, for example `... && cd {path} && npm ci`. |
| `precheck` | nothing | Local checks to run beside the diff review: `budgetMinutes`, `steps`, `tests`, and `env` (values set for every step; `""` unsets one, such as `"CI": ""`). |
| `testFiles`, `generated` | TypeScript test files, none | What may change after review without a new round. `"testFiles": []` sends every later change back to review. |
| `merge` | `gh pr merge --squash`, 10 | `command`, with `{pr}` and `{sha}`; `maxBehind`: how many commits behind the base an approved head may be (`null` for no limit). |

## Who reviews

Each stage seats the first `count` seats, in order, whose family is not the author's.

```jsonc
{
  // One reviewer on the plan, three on the diff.
  "plan": { "count": 1 },
  "diff": {
    "count": 3,
    "seats": {
      // Any program can be a reviewer: its stdout is the review.
      "local": { "runner": "command", "family": "local", "model": "qwen-coder", "effort": "high", "minutes": 15,
                 "command": ["my-reviewer", "--model", "{model}", "--prompt-file", "{promptFile}"] },
      // Change a default seat's model, or drop a seat.
      "codex": { "model": "gpt-*-sol", "effort": "xhigh" },
      "gemini": null
    }
  }
}
```

Built-in runners are `codex`, `claude`, `agy` and `command`. A `*` in a model name resolves to the newest version that runner lists. A review must end with `BLOCKING: <n>` and one `VERDICT: PASS` or `VERDICT: FAIL` line; the gate sends that contract with every prompt.

## Who orchestrates

```jsonc
{ "authors": { "claude": "anthropic", "codex": "openai", "gemini": "google" } }
```

The session model orchestrates and, unless you say otherwise, writes the code. Every round names the author (`--author gemini`), and that family is left out of its reviewers.

## Who decides, and when

```jsonc
{
  "decision": {
    "by": "owner",                       // or "jev-1.13.0", "gpt-6-luna", or {"command": ["my-decider"]}
    "after": { "plan": 3, "diff": 2 },   // failed rounds in a row before a decision is needed
    "stages": ["diff"],                  // where "by" may decide; at other stages the owner does
    "ceiling": 5,                        // counted reviews from which only the owner decides
    "accept": 0.6, "acceptImplement": 0.9, "margin": 0.2
  }
}
```

A decider never approves a failing change. It picks the next step among those the evidence allows: review a checked repair, take a smaller repair, track optional work separately, start implementing a settled plan, or ask the owner. A command decider reads `{"state", "options"}` on stdin and prints `{"action", "reason"}`. A decision service is asked in both option orders and must agree with itself. Any failure, doubt or unoffered action goes to the owner. Both hosted services and a command’s JSON input receive fixed choices, review stage, remaining budget, previous action, capped counts by kind, and the repair-check result when applicable. The full evidence stays in the local packet. Use the `private` kind for an owner-only decision.

## Tickets

```jsonc
{ "tracker": { "kind": "github", "states": { "started": "in progress", "review": "in review", "done": "closed" } } }
```

On GitHub Issues the started and review states are labels, and done closes the issue.

## Local checks

```jsonc
{
  "precheck": {
    "budgetMinutes": 12,
    "steps": [
      { "name": "lint", "run": "npm run lint" },
      { "name": "typecheck", "run": "npx tsc --noEmit" },
      { "name": "codegen", "run": "npm run codegen:check" }
    ],
    "tests": {
      "run": "npx vitest run --maxWorkers={workers} --reporter=dot --reporter=json --outputFile.json={report} {files}",
      "select": "git diff --name-only --diff-filter=d {base} {candidate} -- '*.test.ts'",
      "report": "vitest", "msPerFile": 1000, "first": ["test/guards/**"],
      "history": { "workflow": "CI", "job": "^test" }
    }
  },
  "generated": [{ "paths": ["src/gen/**"], "step": "codegen" }]
}
```

Steps run on the staged tree inside the budget; what the budget does not reach is left to CI. `select` prints the test files to run, one per line (here, the ones the change touches); without it the whole suite runs once. With a vitest JSON report, failing tests are named, ordered by risk on the next run, and can be shown to be pre-existing against the base. A generated file may change after review only when its step passes on that exact tree.

## Merge

The default merges with `gh pr merge {pr} --squash --match-head-commit {sha}`, which refuses a head other than the approved commit. For a custom queue, pass `{sha}` to a command that binds its queue entry to that commit and invalidates it on a later push. A label alone cannot enforce this. The gate rechecks the head before calling the adapter; the adapter must enforce the match when it merges.

## `SHEPHERD.md`

Put repository-specific steps in `SHEPHERD.md` at your repository's root: the generator to rerun after certain edits, a migration only a person applies, a hook's quirks, how your merge queue reports. It can add steps and stops, never remove a gate.

## Trust

Settings run commands: reviewer seats, the decider, precheck steps, the worktree and merge commands. A repository's `shepherd.config.json` is trusted the way its `package.json` scripts are, so run Shepherd only in repositories you trust. Reviewers run with your shell's environment (never the worktree's `.env`), read-only where their CLI supports it.

Two reviewers of the same family can be seated together when neither is the author's. Give each stage seats from different families if you want agreement across model families.

## Commands

Everything runs through `shepherd`, on Bun or Node (set `SHEPHERD_RUNTIME=node` or `bun` to choose).

| Command | Purpose |
|---|---|
| `shepherd doctor`, `shepherd init` | Check this machine and repository; write first settings. |
| `shepherd gate roster`, `settings`, `workspace <name>` | Who reviews and decides; the settings in force; a worktree's commands. |
| `shepherd gate plan\|diff <manifest> --author <name>` | One review round. |
| `shepherd gate proceed` | Record the plan decision: a pass, or the owner's override. |
| `shepherd gate decide <stage> [evidence.json]` | The decision after failed rounds. |
| `shepherd gate close <record.json>` | Close one dissent that is only plan wording. |
| `shepherd gate record [--head <sha>]` | The pull request's record lines, and whether the tree is approved. |
| `shepherd gate merge <PR> --head <approved-commit-SHA> --approved "<your words>"` | Merge, once the head is approved, fresh and green. |
| `shepherd gate clock <delivery> <event> <id> [reason]`, `cap-report` | Mark or report owner questions, pauses and PR opening for this repository. |
| `shepherd gate handoff` | Print the resume comment. |
| `shepherd precheck` | Your checks, on the staged tree. |
| `shepherd tracker issue\|comment\|state\|assign\|create` | The ticket, on Linear or GitHub Issues. |
| `shepherd metrics` | Merged pull requests with Shepherd's records against the rest. |

Receipts live in the worktree's git directory. A copy, with what each reviewer was asked and answered, stays in `~/.shepherd/`.
