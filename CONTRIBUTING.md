# Contributing

Thanks for helping. Shepherd is small on purpose: one skill file, a few tools, no runtime dependencies.

## Set up

```bash
git clone https://github.com/pbse/shepherd && cd shepherd
bun install
bun test              # unit tests, and one whole run on a throwaway repository with fake reviewers
bun run test:node     # the same whole run with the tools on Node
bun run typecheck
```

You need Bun to run the tests. The tools themselves must keep running on both Bun and Node.

## Where things are

| File | What it is |
|---|---|
| `SKILL.md` | The steps an agent follows. Plain words; it is read by models and by people. |
| `Tools/roster.ts` | Every rule that can be a pure function: settings, who reviews, verdicts, the cap. Test these in `roster.test.ts`. |
| `Tools/gate.ts` | Runs rounds, keeps receipts, approves or refuses. Git and process work only. |
| `Tools/precheck.ts` | Runs the repository's own checks on the staged tree. |
| `Tools/tracker.ts` | Linear and GitHub Issues. |
| `Tools/config.ts` | Loads settings and computes the policy hash. |
| `Tools/setup.ts` | `shepherd doctor` and `shepherd init`. |
| `Tools/smoke.test.ts` | A whole change, plan to approval, through the real tools. |
| `shepherd.defaults.json` | Every setting and its default. |

## Rules for a change

1. **A choice is a setting, not a fork.** If two teams could reasonably want different behavior, add a setting with today's behavior as the default. Validate it in `loadSettings` (unknown keys and bad values are refused with their path) and describe it in `docs/configuration.md`.
2. **The gate never guesses.** A missing answer, a failed read or an unparsable line is a refusal, never a pass.
3. **Every refusal says what to do next.** One line: what was refused, why, and the command or the person that moves it forward.
4. **What the gate allows or refuses has a test.** Pure rules in `roster.test.ts`; anything that touches git in `smoke.test.ts`.
5. **A new way to weaken a review must be visible.** If a setting or flag lowers the bar, it belongs in the policy (`policyOf`) so the pull request shows it.
6. **No new runtime dependency**, and nothing that works on only one of Bun and Node, or only on macOS.
7. **Plain words.** Comments and messages say what is true now, not how the code got here.

## Adding a reviewer CLI

Most CLIs need no code: add a `command` seat in the settings (see docs/configuration.md). Add a built-in runner in `gate.ts` (`invocation`) and `roster.ts` (`resolve`, `readOutput`) only when the CLI can list its models or report which model answered, so the gate can check them.

## Adding a tracker

Add a branch per verb in `Tools/tracker.ts` (`issue`, `comment`, `state`, `assign`, `create`), keep the JSON shape `issue` prints, and add the kind to `loadSettings`.

## Pull requests

Keep them small and say how you checked them. CI runs the tests on macOS and Linux, on Bun and on Node.
