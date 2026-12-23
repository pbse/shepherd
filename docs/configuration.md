# Configuration

Settings merge in this order, each a subset of the same JSON shape:

1. `shepherd.defaults.json` in this repository, the defaults;
2. `shepherd.config.json` at your repository's root, **as your base branch has it at the fork point**. Commit it to the base branch; an edit in a feature branch is reviewed like any other change and takes effect once merged. The base branch itself is found from your own file, else from the remote's default branch, never from the working copy. A checkout made with `git init` rather than `git clone` may not have recorded that default branch: `git remote set-head origin -a` records it;
3. `~/.shepherd/config.json`, your explicit personal overrides.

If the repository has no team file, step 2 uses the machine suggestions in `~/.shepherd/machine.json`. Even an empty team file selects the shipped team defaults. `shepherd init --force` refreshes only the machine file. Older versions wrote suggestions into the personal file. Review that file once after upgrading and remove any overrides you no longer want.

An explicit `init --author` is remembered on this machine. `doctor` and `gate roster` use that author unless you pass another. An unknown key or an invalid value is refused with its path. `shepherd gate settings` shows the files in use. Run `shepherd doctor` in the target checkout to check hosting, reviewer tools, the decision command or credential, local checks and team skill files. The first real review verifies model access.

The settings that shape a review (reviewers, the bar, the decider, the checks, what may change after review) are hashed into one **policy**. Every round records it. If the policy in force changes during a run, the next step refuses until the round is run again, and each pull request lists what differs from the defaults.

## First install

Run the installer from the repository you want to use. It links Shepherd and runs `shepherd init`. For a links-only install, use `sh "$HOME/shepherd/install.sh" --links-only` and run setup later. Reinstalling keeps an existing profile. Run `shepherd doctor --author NAME` in each target repository to check its hosting, reviewers, credentials and checks.

On a new machine, setup looks for installed reviewer programs, a Jev or OpenAI key, a Linear key, and GitHub Issues on the current repository. A Jev key alone selects the shipped Jev model. An OpenAI key still needs an explicit model name. When both trackers are available, setup asks which one you use. For a desktop author, pass `--author codex` or another configured author name. A smaller reviewer count requires agreement.

Without a terminal, an unanswered choice exits with code 2 and instructions to resume. Setup writes the machine profile after all choices are settled. Scripts can pass the same flags to the installer or to `shepherd init`. For example:

```sh
shepherd init --decider jev --key-file "$HOME/.config/team/decisions.env" --tracker github
shepherd init --decider-command my-decider --tracker linear --accept-reviewers
```

Define a reviewer of your own with `--seat` ([Any model, through any CLI](#any-model-through-any-cli)). Use `--decider owner` to make the review decisions yourself. Use `--decider gpt-…` with your actual model name for OpenAI. A command with arguments, additional reviewer families and stage hooks use the existing configuration format below. Setup checks that a configured program is installed. The first actual review or decision verifies provider access.

The installer, doctor and runtime read the named credential from the process environment first. With an explicit `decision.keyFile`, they then check that file. Otherwise they check `.env` in the target repository’s main checkout, then `.env` in `~/.shepherd` (or `SHEPHERD_HOME`). Use `TYPESAFE_API_KEY` for Jev, `OPENAI_API_KEY` for OpenAI and `LINEAR_API_KEY` for Linear. Supply file paths at a prompt. Setup saves only the choices and any explicit path.

| Setting | Default | What it does |
|---|---|---|
| `base`, `remote` | `main`, `origin` | The branch changes merge into. `"remote": ""` uses a local branch. |
| `plansDir` | `docs/plans` | Where the plan file is written and shipped. |
| `tmpDir` | `.shepherd/tmp` | Working files; the gate keeps it ignored. |
| `rules` | `[]` | Files every run and every reviewer reads, for example `["CONTRIBUTING.md", "REVIEW.md"]`. |
| `hooks` | `{}` | Team skill files to run in order at pickup, plan, implement, diff, CI or merge. |
| `authors` | `{"claude": "anthropic", "codex": "openai"}` | Who may orchestrate and write, and each one's model family. |
| `plan`, `diff` | two reviewers each | `count`, optional `order`, and `seats`. `plan.bar` is the score each reviewer must give (38 of 40). |
| `decision` | Jev, after 2, ceiling 5 | Who decides after failed rounds, and when. |
| `simplify` | Ponytail | The simplicity pass each round requires; `null` turns it off. |
| `tracker` | Linear | `kind`: `linear` or `github`; `states`: your names for started, review and done. |
| `github` | Base Git remote | `repository` identifies the GitHub PR repository when the remote cannot identify it. `issueRepository` defaults to it. Use `owner/repo` or `host/owner/repo`. `pushRemote` defaults to `remote.pushDefault` or the base remote. An SSH remote that names a host alias from your SSH configuration (`git@github-work:owner/repo`) is resolved to the alias's real host. `shepherd gate hosting` prints the resolved targets. |
| `skill` | unset | `ref`: the Shepherd revision every run must be, a tag or a full commit of Shepherd's own repository. Unset, a run must match the default branch of Shepherd's upstream. See [Pin a Shepherd version](#pin-a-shepherd-version). |
| `workspace` | `git worktree` | `create` and `remove` commands, with `{name}`, `{branch}`, `{path}`, `{baseRef}`, `{main}`. Add your install step here, for example `... && cd {path} && npm ci`. The default creates the branch with `--no-track`, so it never takes the base branch as its upstream and a bare `git push` cannot target the base. Keep that flag in your own command. |
| `precheck` | package test script when available | Local checks beside diff review. Configure `steps` or `tests` for any stack. Set `ciOnly: true` to require a passing hosted check at merge. |
| `testFiles`, `generated` | TypeScript test files, none | What may change after review without a new round. `"testFiles": []` sends every later change back to review. |
| `merge` | `gh pr merge --squash`, 10 | `command`, with `{pr}` and `{sha}`; `maxBehind`: how many commits behind the base an approved head may be (`null` for no limit). |

## Run your team's skills

Commit your skill and its registration on the base branch. For example, put the team's release checklist in `.agents/skills/release-check/SKILL.md`, then add this to `shepherd.config.json`.

```json
{
  "hooks": {
    "pickup": [".agents/skills/scope-check/SKILL.md"],
    "merge": [".agents/skills/release-check/SKILL.md"]
  }
}
```

Choose any of `pickup`, `plan`, `implement`, `diff`, `ci` and `merge`. Each list runs in order. A repository path uses the file on the base branch at the fork point. A personal installation can use an explicit path such as `~/.agents/skills/release-check/SKILL.md`; supported user directories are `.agents/skills`, `.claude/skills` and `.codex/skills`. The file must be readable on every machine using that configuration.

Shepherd gives the active agent the skill text, its source and a token. The agent performs the work and records what it observed. A stopped run resumes at the first unfinished skill. For example, `shepherd gate hook merge --pr 42` gives the next release skill after the reviewed PR head passes its checks. Results stay in the worktree's `shepherd/receipts.jsonl` under its Git directory. These entries are the agent's account of what it did. Put a command in `precheck.steps` when you need Shepherd to execute it and enforce its exit status.

Use pickup or implementation skills for preparation. Use plan and diff skills to inspect the candidate. A different tree invalidates that inspection. CI and merge skills inspect the open PR on its reviewed commit. Write a safe resume step for a skill with side effects. Access to services, release decisions and merge approval follow the calling stage's permissions.

## Who reviews

Each stage seats the first `count` seats, in order, whose family is not the author's.

```json
{
  "plan": { "count": 1 },
  "diff": {
    "count": 2,
    "seats": {
      "local": { "runner": "command", "family": "local", "model": "qwen-coder", "effort": "high", "minutes": 15,
                 "command": ["my-reviewer", "--model", "{model}", "--prompt-file", "{promptFile}"] },
      "codex": { "model": "gpt-*-sol", "effort": "xhigh" },
      "gemini": null
    }
  }
}
```

Built-in runners are `codex`, `claude`, `agy` and `command`. A `*` in a model name resolves to the newest version that runner lists. A command can use `{stage}` for `plan` or `diff`. For either verdict, report `Reviewed input: plan` or `Reviewed input: diff` after inspecting the required material. Use `Reviewed input: unavailable` if it cannot be read. Report `Could not verify: none` or `Could not verify: optional: <detail>` for an optional check. A review must end with `BLOCKING: <n>` and one `VERDICT: PASS` or `VERDICT: FAIL` line; the gate sends that contract with every prompt.

If one reviewer cannot read the input, Shepherd retries that reviewer once. On a later retry of an incomplete round, Shepherd can reuse another reviewer's pass when its saved answer, candidate, base, manifest, author, models, policy and plan decision still match. A reported defect, a changed input, or an owner-authorized reread requires fresh review. An older passing result without the access declaration can require one fresh review after upgrade.

## Any model, through any CLI

How a model is reached is your choice. A seat is only settings: the program to run, the model to ask it for, and the environment it runs in. Shepherd needs nothing from that program except a review on its stdout, so Gemini through agy, Gemini through another CLI, a model behind your company's gateway and a local model are all the same kind of seat.

The quick way is to say it at setup. Each `--seat` defines one seat, and you can repeat it:

```sh
shepherd init --seat 'name=gemini family=google model=gem-3-pro command="your-gemini-cli --model {model} --prompt-file {promptFile}"'
shepherd init --seat 'name=local family=meta model=llama-* command="your-cli run {model} {promptFile}" models="your-cli list" fallback=llama-small first'
shepherd init --seat my-seat.json
```

- **As words.** `name`, `family`, `runner`, `model`, `effort`, `minutes`, `command`, `models`, `fallback` (a model, or `none`), `fallback.effort`, `fallback.minutes`, `env.NAME=value`, `stage` (`plan`, `diff` or `both`) and `first`. Quote a value that has spaces; `command` and `models` are split into arguments the way a shell would.
- **As JSON.** An object with a `name` and any setting from the table below, optionally `stages` and `first`; or the path of a JSON file that holds one object or a list. Nothing a seat can be is left out.
- **A name a shipped seat has** (`gemini`, `codex`, `claude`) changes how that seat is reached, and drops the old program's fallback and environment. A new name adds a seat; `first` seats it ahead of the others.
- **Where it is saved.** In this machine's profile, with the rest of what setup chose, for repositories that have no team file. Setup keeps what the profile already had, so a seat can be added at any time. With `--personal` the seat goes into your own `~/.shepherd/config.json` instead, which applies in every repository and over a team file; there the seats are saved exactly as written.
- **What is checked.** The seat's program must be installed, and its settings must be valid. A mistake is named and nothing is saved. The first review proves the program can answer.

The same seat written by hand, in a settings file, uses the `command` runner. This replaces the shipped `gemini` seat with a program of yours:

```json
{
  "plan": { "seats": { "gemini": { "runner": "command", "family": "google", "model": "gemini-*-pro",
    "command": ["your-gemini-cli", "--model", "{model}", "--effort", "{effort}", "--prompt-file", "{promptFile}"],
    "models": ["your-gemini-cli", "models"],
    "fallback": { "model": "gemini-*-flash" },
    "env": { "YOUR_CLI_PROFILE": "review" } } } }
}
```

Give the same seat under `diff`. Every seat, whatever its runner, gets the same treatment from the gate: a time limit, a check that the answer is a review with one verdict, one more ask when the answer is in the wrong shape, and the record of what ran.

| Field | What it does |
|---|---|
| `command` | The program and its arguments, with `{model}`, `{effort}`, `{minutes}`, `{stage}`, `{promptFile}`, `{prompt}` and `{cwd}` filled in. It runs in the worktree, must read the repository itself, and must not write to it. Its stdout is the review; a non-zero exit, a timeout or no text is a failed seat. |
| `family` | Whose model it is. A seat never reviews work its own family wrote, so name it truthfully. |
| `models` | Optional. A command that prints the models the program can run, one per line, the ID first. With it, a `*` in `model` resolves to the newest listed version and an unlisted model is refused before a round. Without it, the model is passed as written and a `*` is refused. |
| `fallback` | Optional. Another `model` (and `effort`, `minutes`) to run once when the first gave no review at all. A fallback that is not listed does not stop the seat: it runs without one, and `shepherd gate roster` says so. |
| `env` | Optional. Variables added to this seat's process, and to its `models` command, for a program that takes its credentials or endpoint from the environment. Settings are printed by `gate settings` and hashed into the policy, so name a mode or a file here, never a secret. |

Three runners are built in for the CLIs whose own reports the gate can check. They take the same `model`, `effort`, `minutes`, `fallback` and `env`, and need no `command`:

- `codex` and `claude` report which model answered, and an answer from another model is refused.
- `agy` seats any model `agy models` lists, on the sign-in agy already has. A name is tried with its effort (`gemini-4-neon-high`) and then as written (`gemini-pro-orchestrator`). The seat's family follows the model's name, so a `claude-...` model through agy is an `anthropic` reviewer. To review on Vertex AI with Application Default Credentials instead of agy's sign-in, set `"env": { "AGY_ADC_AUTH": "1", "AGY_REVIEW_SETTINGS": "{\"modelProvider\":\"\"}" }` on the seat.

The shipped seats (`gemini` on agy, `codex`, `claude`) are only defaults for the tools many people have. `shepherd init` keeps the ones installed on your machine, and any of them can be replaced as above or removed with `null`. `shepherd gate roster` shows what each seat resolves to before any round.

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

A decider never approves a failing change. It picks the next step among those the evidence allows: review a checked repair, take a smaller repair, track optional work separately, start implementing a settled plan, or ask the owner. A command decider reads `{"state", "options"}` on stdin and prints `{"action", "reason"}`. A decision service is asked in both option orders and must agree with itself. Any failure, doubt or unoffered action goes to the owner. Both hosted services and a command’s JSON input receive fixed choices, review stage, remaining budget, previous action, capped counts by kind and by repeated, new and absent decisions (see [repair checks](repairs.md)), and the repair-check result when applicable. The full evidence stays in the local packet. Use the `private` kind for an owner-only decision.

## Tickets

```jsonc
{ "tracker": { "kind": "github", "states": { "started": "in progress", "review": "in review", "done": "closed" } } }
```

On GitHub Issues the started and review states are labels, and done closes the issue.

## Local checks

With no explicit check, Shepherd looks for a nonempty `scripts.test` in the root package on the base branch. It uses the declared package manager or matching lockfile. It uses npm when neither exists. An ambiguous package manager or another stack needs an explicit command. For example, use `{"precheck":{"steps":[{"name":"unit","run":"python -m unittest discover -s tests"}]}}` for a Python project using unittest.

For a repository that runs checks only on its host, set `{"precheck":{"ciOnly":true}}`. The PR can open, and the merge gate waits for at least one passing hosted check on that head. With local checks and no passing hosted checks, the gate requires a local run that executed checks for the exact tree and left nothing to CI.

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

## Pin a Shepherd version

By default the gate runs only a Shepherd whose contents match the default branch of its upstream, and each round fetches that upstream to check. A new commit there stops a run until the install is updated (`git pull --ff-only`), or the owner allows `--stale-ok`, which the records show.

To stay on a release your team has vetted, name it in the team file or your own:

```json
{ "skill": { "ref": "v1.4.0" } }
```

`ref` is a tag or a full commit of Shepherd's own repository. Every run must then be exactly that revision: check it out in the install (`git -C "$HOME/shepherd" checkout v1.4.0`). A pinned revision that is already present needs no fetch. The pin is part of the policy, each pull request's `Reviewers:` line names it, and an install that is not a git checkout is refused, since it cannot show its revision. `"skill": null` in a later file removes the pin.

## Trust

Settings run commands: reviewer seats, the decider, precheck steps, the worktree and merge commands. A repository's `shepherd.config.json` is trusted the way its `package.json` scripts are, so run Shepherd only in repositories you trust. Reviewers run with your shell's environment (never the worktree's `.env`), read-only where their CLI supports it.

Two reviewers of the same family can be seated together when neither is the author's. Give each stage seats from different families if you want agreement across model families.

## Commands

Everything runs through `shepherd`, on Bun or Node (set `SHEPHERD_RUNTIME=node` or `bun` to choose).

| Command | Purpose |
|---|---|
| `shepherd precheck --full` | Run all configured steps and the whole unit suite without the incremental selector, within the normal time budget. |
| `shepherd doctor`, `shepherd init` | Check this machine and repository; write first settings. |
| `shepherd gate roster`, `settings`, `workspace <name>` | Who reviews and decides; the settings in force; a worktree's commands. |
| `shepherd gate tree` | The `<merge-base>/<tree>` a round on the worktree as it stands would record, for the simplicity line. |
| `shepherd gate hook <stage> [--pr <number>]` | The next team skill or a completion marker. Supply the PR for CI and merge. |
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
