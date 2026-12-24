# Contributing

Thanks for considering a contribution.

## Ground rules

- Be precise and technically direct; keep discussions focused on the change.
- All changes must keep the quality gates green:

```bash
npm run lint           # ESLint
npm run format:check   # Prettier
npm run typecheck      # tsc --noEmit
npm test -- --coverage # Vitest with thresholds (85/85/80/85)
npm run build          # tsup build (index + cli) + d.ts
```

## Workflow

1. **Discuss first for behavior changes.** Open an issue describing the use
   case before changing public API or metric semantics.
2. **Branch & commit.** Use Conventional Commit messages
   (`feat:`, `fix:`, `test:`, `docs:`, `bench:`, `chore:`, `ci:`).
3. **Tests required.** Bug fixes need a regression test that fails without the
   fix. New behavior needs unit coverage plus (where applicable) a
   hand-computed fixture — every metric change must show the expected math.
4. **Docs required for public API changes.** Update `README.md` and
   `CHANGELOG.md` (Unreleased section).
5. **Determinism is a contract.** Any change to metric formulas, seeding, or
   bootstrap behavior is a breaking change unless proven otherwise; document
   the numeric impact in the PR description.

## Design constraints

- **Zero runtime dependencies** in `dependencies` — new runtime deps will be rejected.
- Metrics are pure functions: no I/O, no clock, no global state.
- All statistical procedures must be seeded and reproducible across machines.
- Parse errors are data, not control flow: `parseDataset`/`parseRun` throw
  `EvalError` with row/line context and never guess at malformed input.
- No network I/O anywhere in `src/`; the only filesystem access is the
  explicitly requested `loadFile` and the CLI's `--out` target.

## Reporting bugs

Include: minimal reproduction (ideally a failing test), Node version, the
JSONL snippet that triggers the behavior, and expected vs actual output.
Never include private document collections or credentials.
