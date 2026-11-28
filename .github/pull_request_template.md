## What changes

## Why

## How it was checked

- [ ] `bun test` and `bun run typecheck` pass
- [ ] `bun run test:node` passes (the tools also run on Node)
- [ ] A change to what the gate allows or refuses has a test in `Tools/roster.test.ts` or `Tools/smoke.test.ts`
- [ ] A new or changed setting is in `shepherd.defaults.json`, checked in `loadSettings`, and described in `docs/configuration.md`
- [ ] `SKILL.md` says what the tools now do
