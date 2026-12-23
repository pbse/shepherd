# Repairing a failed review

A first review needs no extra file. Keep the existing plan, reviewer roster, precheck, review limit and owner permissions. Run the commands below from the ticket worktree. Replace `.shepherd/tmp` with your configured `tmpDir`.

## Before another review

1. Check the failing input on the original code and the base. If the base already fails, verify whether the change makes it worse or promises to fix it. Show reviewers the result. Never invent a passing result to refute an incorrect finding. Ask for a scope decision if the expected outcome is disputed.
2. Inspect all callers of the same decision. Fix the shared cause or remove the unnecessary path. At the review limit, run `shepherd gate decide plan` or `shepherd gate decide diff` **before editing**. Follow the recorded action and retain the required permission flags.
3. After editing, stage a diff candidate. Run `shepherd gate cases diff > .shepherd/tmp/cases.json` (or use `plan`). The command reconstructs blockers from this stage, including earlier failures and any plan override carried into the diff. Identical cases share one check. If `checks` is empty, omit `--cases`.
4. Keep the identifiers, version, reviewed input and expected outcome. Fill each check's `kind`, `reference`, `neighbor.input`, `neighbor.expected` and any requested challenge inputs and expected results. Use the chosen repair's control at the cap. Name the actual command or inspected line. Use short, synthetic inputs and results safe for the configured reviewers.
5. Write the observations from the check into the separate file named by `trace`. Pass `--cases .shepherd/tmp/cases.json` alongside the usual round arguments. The gate reads the results before spending a review. Recreate both files if the tree or review changes. When a proposal fails, fix it first.

### Example

For a greeting bug with a proposed correction, use a small check against the candidate. The following example assumes a project with a named export `greet` in `greet.js`, and a generated case with input `Ada`, expected `hello Ada` and neighbor `Lin`, expected `hello Lin`. Run from the project root after filling the case as above with `kind` set to `run`.

```sh
node --input-type=module <<'JS'
import { readFileSync, writeFileSync } from "node:fs";
import { greet } from "./greet.js";
const { version, tree, checks, trace } = JSON.parse(readFileSync(".shepherd/tmp/cases.json", "utf8"));
const results = checks.map(({ at, original, neighbor, challenges }) => ({
  at, executed: true,
  samples: [original, neighbor, ...challenges].map(({ input }) => ({ input, observed: greet(input) }))
}));
writeFileSync(trace, JSON.stringify({ version, tree, results }));
JS
```

A plan or a specific wording finding can use `kind: "inspection"` with `executed: false` and observations from reading the cited source. A measurement or behavior in the diff needs execution. Use one result per check, in order. Results are short strings. Keep expected values out of the trace generator. This checks consistency and provenance within the workflow. A local file cannot prove that a trusted author ran a command honestly. Reviewers still independently check the evidence and code.

For a boundary or identity decision, put one stable line in the plan, for example `Repair rule: AC1@expiry:limit | accept the final day`. The reviewer uses `[AC1@expiry:limit] final day` in the repair case. The gate requests below, equal and above for a limit, removal, duplication, replacement and reordering for identity, and an interaction for both. A `Measurement:` prefix also asks for healthy, missing and combined failure results. Missing evidence must return `inconclusive`. Keep prior rules and test distinct inputs. When the same decision fails in another round, use a new neighbor distinct from the earlier controls and failing inputs. Two reviewers flagging the same case in one round need only one check. Do not add rule lines for ordinary prose.

## At the decision limit

Keep the packet version from `gate decide`. A decider sees capped counts of repeated, added and absent rules. Absence in the latest response proves nothing about resolution. An existing fact named by `Retrieve: path:line` or one uniquely moved owner and date row can be checked again. A missing fact or ambiguous citation cannot authorize implementation.

Use `shepherd gate decide diff --smaller` only for a real alternative. The template supplies result paths. Write `primary.json` and `smaller.json` in the scratch directory from separate probes. Each has the packet's `version`, `choice` (primary or smaller) and one object per required finding ID. Each object names `repair` (the exact next step or smaller fix), `originalInput`, `neighborInput`, the two observed strings `original` and `neighbor`, and any `challenges` with results. The smaller option needs both probes on identical inputs and outcomes.

The decider can authorize one more review, never a passing verdict. Run all selected reviewers. For an unchanged promise and base with only a cited plan sentence modified, use `--delta`. The gate highlights the sentence, proof and control. Changed behavior, a new recording requirement or a changed design needs the normal wider review.
