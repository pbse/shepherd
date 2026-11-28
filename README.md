# Shepherd

Shepherd is an agent skill that carries one ticket from pickup to your base branch. The session model plans and writes the change; other models review the plan and then the exact diff; a person approves the merge. A small gate tool keeps the records and refuses any step the reviews do not support.

It runs in Claude Code and in Codex, on GitHub, with tickets in Linear or GitHub Issues.

```
ticket ─▶ plan ─▶ plan review ─▶ implement ─▶ precheck + diff review ─▶ PR ─▶ CI ─▶ owner approves ─▶ merge
            ▲          │ FAIL                        ▲        │ FAIL
            └── fix ◀──┘                             └─ fix ◀─┘
                 after N failed rounds: the decider picks the next step, or the owner does
```

## What it holds to

- **No model reviews its own family's work.** Reviewers come from outside the family that wrote the change.
- **Reviews bind to exact trees.** A round reviews one tree; any edit during it voids it. Approval covers that tree, or that tree replayed onto a moved base, and nothing else.
- **A plan must clear a bar before code is written**: each reviewer scores it on four axes, and a claim counts only with its artifact (a `path:line`, a row, a command output).
- **Loops end.** After a set number of failed rounds the next round needs a recorded decision, and from a ceiling only the owner decides.
- **A change cannot lower its own bar.** The repository's settings are read from the base branch at the fork point, and the gate runs from the installed skill, never from the tree under review.
- **One human gate.** The owner's own message approves the merge of one exact commit.

## Requirements

- [Bun](https://bun.sh), git, and the GitHub CLI (`gh`), signed in.
- The CLIs of the reviewers you seat. The defaults use `codex`, `claude` and `agy` (Gemini on Vertex, with `jq` and Application Default Credentials). Seat fewer or others in the settings.
- For Linear tickets, `LINEAR_API_KEY` in the environment or the checkout's `.env`.

## Install

```bash
git clone https://github.com/pbse/shepherd ~/shepherd
ln -s ~/shepherd ~/.claude/skills/Shepherd      # Claude Code; link it into your Codex skills folder the same way
```

Then, in a repository: `/Shepherd ABC-123` (Linear) or `/Shepherd 42` (a GitHub issue). `bun --no-env-file ~/shepherd/Tools/gate.ts roster` shows who would review and who decides.

## Configuration

Settings merge in this order, each a subset of the same JSON shape:

1. `shepherd.defaults.json` in this repository, the defaults;
2. `shepherd.config.json` at your repository's root, **as your base branch has it at the fork point**. Commit it to the base branch; an edit in a feature branch is reviewed like any other change and takes effect once merged;
3. `~/.shepherd/config.json`, yours alone.

An unknown key or an invalid value is refused with its path. `gate.ts settings` prints the result.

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
| `workspace` | `git worktree` | `create` and `remove` commands, with `{name}`, `{branch}`, `{path}`, `{baseRef}`. |
| `precheck` | nothing | Local checks to run beside the diff review. |
| `testFiles`, `generated` | TypeScript test files, none | What may change after review without a new round. |
| `merge` | `gh pr merge --squash` | The merge command, with `{pr}` and `{sha}`. |

### Who reviews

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

### Who orchestrates

```jsonc
{ "authors": { "claude": "anthropic", "codex": "openai", "gemini": "google" } }
```

The session model orchestrates and, unless you say otherwise, writes the code. Every round names the author (`--author gemini`), and that family is left out of its reviewers.

### Who decides, and when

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

A decider never approves a failing change. It picks the next step among those the evidence allows: review a checked repair, take a smaller repair, track optional work separately, start implementing a settled plan, or ask the owner. A command decider reads `{"state", "options"}` on stdin and prints `{"action", "reason"}`. A decision service is asked in both option orders and must agree with itself. Any failure, doubt or unoffered action goes to the owner. What is sent is the plan's acceptance criteria, the reviewers' findings and your evidence for each, so check that it may leave your machine, or use `owner`.

### Tickets

```jsonc
{ "tracker": { "kind": "github", "states": { "started": "in progress", "review": "in review", "done": "closed" } } }
```

On GitHub Issues the started and review states are labels, and done closes the issue.

### Local checks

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

### Merge

The default merges with `gh pr merge {pr} --squash --delete-branch --match-head-commit {sha}`, which refuses a head other than the approved commit. For a merge queue, set `merge.command` to what enqueues the PR (a label, a comment) and describe the wait in `SHEPHERD.md`.

### `SHEPHERD.md`

Put repository-specific steps in `SHEPHERD.md` at your repository's root: the generator to rerun after certain edits, a migration only a person applies, a hook's quirks, how your merge queue reports. It can add steps and stops, never remove a gate.

## Tools

| Command | Purpose |
|---|---|
| `gate.ts plan\|diff <manifest> --author <name>` | One review round. |
| `gate.ts proceed` | Record the plan decision: a pass, or the owner's override. |
| `gate.ts decide <stage> [evidence.json]` | The decision after failed rounds. |
| `gate.ts close <record.json>` | Close one dissent that is only plan wording. |
| `gate.ts record [--head <sha>]` | The PR's record lines, and whether the tree is approved. |
| `gate.ts handoff`, `roster`, `settings`, `cap-report` | The resume comment, who reviews, the settings, past decisions. |
| `precheck.ts` | The local checks, on the staged tree. |
| `tracker.ts issue\|comment\|state\|assign\|create` | The ticket, on Linear or GitHub Issues. |
| `metrics.ts` | Merged PRs with Shepherd's records against the rest: first-CI green, time to merge, reviewer outcomes. |

Run `gate.ts` and `precheck.ts` as `bun --no-env-file ...`, so no reviewer or check inherits a `.env`. Receipts live in the worktree's git directory; a copy, with each round's reviews, stays in `~/.shepherd/`.

## Develop

```bash
bun install && bun test && bun run typecheck
```

`Tools/smoke.test.ts` runs a whole change through the gate on a throwaway repository with fake reviewers.
