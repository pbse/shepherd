# Shepherd

Shepherd takes one ticket all the way to your main branch.

<p align="center">
  <img src="docs/media/shepherd-flow.gif" width="100%" alt="Animation: Shepherd carries ticket ABC-123 through six stages. Claude Code picks it up and writes a plan. Gemini and Codex review the plan; round 1 misses the 38 of 40 bar, the plan is fixed and round 2 passes. Claude Code writes the code. The same reviewers pass the exact diff while lint, types and tests run. The pull request opens with the review receipts and CI goes green. You approve that exact commit and it merges.">
</p>

Your coding agent (Claude Code or Codex) does the work. **Other AI models check it twice**: once on the plan, once on the exact code. **You approve the merge.** A small tool keeps score, so nothing moves forward unless the reviews say it can.

## How it works

<details>
<summary>The same flow as a diagram</summary>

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

</details>

Steps 2 and 4 are the two gates: the same reviewers, first on the plan, then on the code.

If a review fails twice in a row, Shepherd stops looping. A **decider** (a decision model, a program of yours, or you) picks the next step: one more review of a checked fix, a smaller fix, or a question for you. The decider may authorize reviews three through five. After five completed reviews, you decide.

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

Simple tickets use a short plan. The author checks callers and edge cases while writing the change. You can use Ponytail v5, your own skill or a manual check. Every configured reviewer still gives an independent verdict.

**Upgrading an existing installation?** Failed reviews now require a structured repair case. Before the next repair round, use `shepherd gate cases plan` or `shepherd gate cases diff` and follow [the worked example](docs/repairs.md). Start a fresh decision packet for any unfinished decision.

## Why you can trust the result

- **Reviews are tied to exact code.** Change one line during a review and that review no longer counts.
- **No model grades its own family's work.**
- **A change cannot weaken its own review.** Settings are read from your main branch, not from the branch being reviewed, and cannot be loosened mid-run.
- **Nothing is hidden.** The pull request lists who reviewed, every round, and every setting that is weaker than the defaults.
- **Loops end.** After failed rounds someone must decide; Shepherd will not retry forever.
- **Only you merge.** Your own message approves one exact commit.

## Install

Start in the Git repository where you want to use Shepherd. Keep the Shepherd clone in its own folder.

```bash
git clone https://github.com/pbse/shepherd "$HOME/shepherd"
sh "$HOME/shepherd/install.sh"
export PATH="$HOME/.local/bin:$PATH"
shepherd doctor
```

- `install.sh` links the skill into Claude Code and Codex and creates `~/.local/bin/shepherd`. If your shell does not already include `~/.local/bin` on its PATH, add the `export` line above to your shell startup file so the command works in new terminals. To remove the links, run `sh "$HOME/shepherd/install.sh" --uninstall`.
- The installer runs `shepherd init`. It checks the reviewer tools, decision credentials and ticket tracker. If it needs a choice, it asks in the terminal. For example, a machine with one independent reviewer needs your agreement to use one. Existing team and personal settings take precedence.
- For use across repositories, Shepherd can read an existing private env file such as `~/.shepherd/.env`. A custom program can make review decisions. Scripts and desktop agents can pass setup choices as flags. [Setup options](docs/configuration.md#first-install)
- To review with a program of your own, define its seat at setup: `shepherd init --seat 'name=gemini family=google model=<model> command="<program> {model} {promptFile}"'`. [Any model, through any CLI](docs/configuration.md#any-model-through-any-cli)
- Run `shepherd doctor` from the repository where you want to use Shepherd. In a desktop agent, use `shepherd doctor --author codex` or your configured author name.

**You need:** macOS, Linux or WSL. [Bun](https://bun.sh) or Node 22.6+. Git 2.40 or newer and the GitHub CLI (`gh`), signed in. At least one reviewer from a different model family than the agent you write with: Codex, Claude Code or agy work out of the box, and any other program can be configured as a seat.

## Use

In Claude Code, use `/Shepherd 42`. In Codex, use `$shepherd 42`. Replace `42` with your GitHub issue number or Linear ticket ID. Examples for Claude Code follow.

```
/Shepherd ABC-123        a Linear ticket
/Shepherd 42             a GitHub issue
```

To see who would review and who decides, run the command below. If you use multiple authors, add `--author codex` or `--author claude`.

```bash
shepherd gate roster
```

For a fork, run `shepherd gate hosting` to see where the issue, push and PR go. The PR targets the configured Git base remote. Set `github.pushRemote` to your fork's remote. Use `github.issueRepository` when the ticket belongs to a separate project.

## Make it yours

Everything a team might choose differently is a setting. Change only what you need, in `shepherd.config.json` on your main branch (for the team) or in `~/.shepherd/config.json` (for you).

```json
{
  "plan": { "count": 1 },
  "diff": { "count": 2 },
  "decision": { "by": "owner", "after": 3 },
  "tracker": { "kind": "github" },
  "precheck": { "steps": [{ "name": "lint", "run": "npm run lint" }] }
}
```

Your team can plug an existing skill into pickup, plan, implementation, diff review, CI or merge. For example, add `{"hooks":{"merge":[".agents/skills/release-check/SKILL.md"]}}` to the team config. Shepherd runs that checklist on the reviewed commit before asking you to merge. An interrupted run resumes with the next unfinished skill. [Configure team skills](docs/configuration.md#run-your-teams-skills)

You can also add a reviewer program or use your own decision command. [Configuration reference](docs/configuration.md)

For steps only your repository has (a generator to rerun, a migration a person applies, a merge queue), add a `SHEPHERD.md` at its root.

By default a run must match the newest Shepherd on its upstream's default branch. To stay on a release your team has vetted, pin it with `{"skill": {"ref": "<tag or commit>"}}`. [Pin a Shepherd version](docs/configuration.md#pin-a-shepherd-version)

## Defaults

In repositories without team settings, `shepherd init` adapts these defaults to your machine. Every pull request lists changes to the review policy.

| | |
|---|---|
| Reviewers | Two per stage, from the tools you have: Gemini (through agy), plus Codex or Claude, whichever did not write the work. [Any program can be a seat](docs/configuration.md#any-model-through-any-cli) |
| Plan bar | 38 of 40 from each reviewer |
| After 2 failed rounds | A decision model (Jev) picks the next step |
| After 5 completed reviews | Only you decide |
| Simplicity check | The Ponytail plugin, before each review (`"simplify": null` turns it off) |
| Tickets | Linear |
| Merge | Squash, only the approved commit, no more than 10 commits behind main |

## Limits

Shepherd stops careless shortcuts and makes every exception visible. It is not a sandbox: read **[SECURITY.md](SECURITY.md)** for exactly what it guarantees and what it cannot, and keep branch protection on.

## Contributing

```bash
bun install && bun test && bun run test:node && bun run typecheck
```

See **[CONTRIBUTING.md](CONTRIBUTING.md)**. Most ideas fit as a new setting.

## License

[MIT](LICENSE)
