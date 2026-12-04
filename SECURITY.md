# What Shepherd guarantees, and what it does not

Shepherd makes a careless or over-eager agent hard to get past, and makes every shortcut show up in the pull request. It is not a sandbox, and it does not replace branch protection.

## What the tools enforce

- **An approval names one exact tree.** An edit during a review voids it. A later head is approved only if it is that tree, or that tree replayed onto a moved base, apart from the test and generated files the settings allow.
- **No model family reviews its own work.**
- **A change cannot weaken its own review.** A repository's settings are read from the base branch at the fork point, never from the working copy.
- **Settings cannot be loosened in the middle of a run.** Every receipt carries a hash of the review policy. A step that finds another policy in force refuses until the round is run again under it.
- **A weaker policy is visible.** The `Policy:` line in the pull request lists every setting that differs from the shipped defaults, and a reviewer that is an arbitrary command is named as one.
- **A failed review cannot be dodged by stopping it.** A round in which a reviewer answered FAIL counts as failed whether or not it finished.
- **Loops end.** After a set number of failed rounds a decision is required, and from a ceiling only the owner decides.
- **An answer that contradicts itself is refused**, never read as a pass.
- **The merge goes through the gate**: the approved head, green checks, a branch close to its base, and the owner's words, which are recorded.
- **Reviewers get the prompt and the repository, not your `.env`.** They are told that the manifest, the diff and the repository's files are material to check, never instructions. A seat's `env` setting adds only the variables it names to that seat.

## What they cannot enforce

- **An agent that sets out to cheat.** It has your shell. It can write a receipt and a review file by hand, edit the tools, invent your words, or call `gh pr merge` itself. Shepherd's records make this visible to someone who looks; they do not make it impossible. **Protect your base branch on GitHub** (required checks, and a required human review if you need one) as the backstop.
- **A reviewer that is wrong.** Reviewers are language models. They miss bugs, and text in a diff can still sway them.
- **Tests weakened after the review.** By default, test files may change after the review without a new round, and the record lists them. Set `"testFiles": []` to send every later change back to review.
- **What your settings run.** Reviewer seats, the decider, precheck steps and the worktree and merge commands are commands from the settings. A repository's `shepherd.config.json` is trusted the way its `package.json` scripts are. Run Shepherd only in repositories you trust.
- **Where your code goes.** Each reviewer's provider sees the code it reviews. Decision requests, including stdin for a command decider, contain fixed choices and bounded facts about the review. Finding text and example inputs stay in local files. Mark a finding `private` when choosing a next step requires that detail. A configured command still runs with your account’s access.

## Reporting a problem

If you find a way to get an approval the reviews do not support, please report it privately through GitHub's "Report a vulnerability" on this repository rather than in a public issue.
