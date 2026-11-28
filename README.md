# Shepherd

Shepherd takes one ticket all the way to your main branch.

Your coding agent (Claude Code or Codex) does the work. **Other AI models check it twice**: once on the plan, once on the exact code. **You approve the merge.** A small tool keeps score, so nothing moves forward unless the reviews say it can.

## How it works

```mermaid
flowchart TD
    T(["Ticket"]) --> S1["1. Pick up<br/>Read the ticket, make a worktree, write a plan"]
    S1 --> G1{{"2. PLAN REVIEW<br/>Do the reviewers pass it?"}}
    G1 -- "no" --> F1["Fix the plan"]
    F1 --> G1
    G1 -- "yes" --> S3["3. Implement<br/>Your agent writes the code"]
    S3 --> G2{{"4. CODE REVIEW and your local checks<br/>Do the reviewers pass the exact diff?"}}
    G2 -- "no" --> F2["Fix the code"]
    F2 --> G2
    G2 -- "yes" --> S4["Commit, push, open the pull request"]
    S4 --> G3{{"5. CI green?"}}
    G3 -- "yes" --> G4{{"6. YOUR APPROVAL<br/>Merge this exact commit?"}}
    G4 -- "yes" --> M(["Merged, ticket closed"])
    G1 -. "failed twice in a row" .-> D["Decider or you<br/>choose the next step"]
    G2 -. "failed twice in a row" .-> D
```

Steps 2 and 4 are the two gates: the same reviewers, first on the plan, then on the code.

If a review fails twice in a row, Shepherd stops looping. A **decider** (a decision model, a program of yours, or you) picks the next step: one more review of a checked fix, a smaller fix, or a question for you. From the fifth review on, only you decide.

## The parts

```mermaid
flowchart LR
    You(["You"]) <--> A["Your agent<br/>plans, codes, runs the steps"]
    A --> G["gate.ts<br/>runs each review,<br/>approves or refuses"]
    A --> P["precheck.ts<br/>your lint, types, tests"]
    A --> K["tracker.ts<br/>Linear or GitHub Issues"]
    A --> H["git and gh<br/>worktree, PR, CI, merge"]
    G --> R["Reviewers<br/>models from other families"]
    G --> D["Decider<br/>after failed rounds"]
    C[("Settings")] --> G
    C --> P
    G --> L[("Receipts<br/>what was reviewed, by whom")]
    P --> L
```

| Part | Job |
|---|---|
| **You** | Start the run. Answer product questions. Approve the merge. |
| **Your agent** | Follows `SKILL.md`: picks up the ticket, plans, codes, opens the PR. |
| **`gate.ts`** | Sends the plan or the diff to the reviewers and records each verdict. Says yes or no to every next step. |
| **Reviewers** | Other models. Never from the same family as the one that wrote the work. |
| **Decider** | Chooses what happens after repeated failed reviews. Never approves failing work. |
| **`precheck.ts`** | Runs your own checks on the staged code, so CI is green the first time. |
| **`tracker.ts`** | Reads and updates the ticket. |
| **Settings** | Who reviews, who decides and when, your branch, your commands. |
| **Receipts** | The proof: which exact code each reviewer passed. They go into the PR. |

## Why you can trust the result

- **Reviews are tied to exact code.** Change one line during a review and that review no longer counts.
- **No model grades its own family's work.**
- **A change cannot weaken its own review.** Settings are read from your main branch, not from the branch being reviewed.
- **Loops end.** After failed rounds someone must decide; Shepherd will not retry forever.
- **Only you merge.** Your own message approves one exact commit.

## Install

```bash
git clone https://github.com/pbse/shepherd ~/shepherd
ln -s ~/shepherd ~/.claude/skills/Shepherd
```

You need [Bun](https://bun.sh), `git`, and `gh` (signed in), on macOS or Linux, plus the CLI of each reviewer you use. For Linear tickets, put `LINEAR_API_KEY` in your environment or your checkout's `.env`.

## Use

In your repository, tell your agent:

```
/Shepherd ABC-123        a Linear ticket
/Shepherd 42             a GitHub issue
```

To see who would review and who decides:

```bash
bun --no-env-file ~/shepherd/Tools/gate.ts roster
```

## Make it yours

Everything a team might choose differently is a setting. The defaults work out of the box; change only what you need, in `shepherd.config.json` on your main branch or in `~/.shepherd/config.json`.

```jsonc
{
  "plan": { "count": 1 },                      // one reviewer on the plan
  "diff": { "count": 3 },                      // three on the code
  "decision": { "by": "owner", "after": 3 },   // you decide, after three failed rounds
  "tracker": { "kind": "github" },             // tickets are GitHub issues
  "precheck": { "steps": [{ "name": "lint", "run": "npm run lint" }] }
}
```

You can also add any program as a reviewer, let another model run the show, or hand the decision to your own script. See **[docs/configuration.md](docs/configuration.md)** for every setting.

For steps only your repository has (a generator to rerun, a migration a person applies, a merge queue), add a `SHEPHERD.md` at its root.

## Defaults

| | |
|---|---|
| Reviewers | Two per stage: Gemini, plus Codex or Claude, whichever did not write the work |
| Plan bar | 38 of 40 from each reviewer |
| After 2 failed rounds | A decision model (Jev) picks the next step |
| From the 5th review | Only you decide |
| Simplicity check | The Ponytail plugin, before each review (`"simplify": null` turns it off) |
| Tickets | Linear |
| Merge | Squash, only the approved commit, no more than 10 commits behind main |

## Develop

```bash
bun install && bun test && bun run typecheck
```
