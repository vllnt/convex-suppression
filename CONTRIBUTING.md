# Contributing to @vllnt/convex-suppression

Thanks for your interest in contributing!

## Development Setup

```bash
pnpm install
pnpm build
pnpm typecheck
pnpm lint
pnpm test:coverage
```

Use `pnpm build:codegen` only when you need to regenerate checked-in Convex `_generated` files and
have access to the selected Convex project.

## Testing

Tests use [`convex-test`](https://docs.convex.dev/testing) with the `@edge-runtime/vm` environment:

```bash
pnpm test           # single run
pnpm test:watch     # watch mode
pnpm test:coverage  # enforced 100% on covered files
```

Coverage is gated at 100% (`vitest.config.mts`). Every public method needs a happy-path test **and**
at least one adversarial test (auth-denied, invalid input, boundary).

## Code Style

- Prettier + ESLint (run `pnpm lint` before submitting)
- `convexNode` from `@vllnt/eslint-config/convex-node` enforces: namespace separation,
  snake_case filenames, no bare `v.any()`, require returns validators, no N+1 queries
- No `any` — use `unknown` + type guards
- Explicit return types on public APIs
- Mutations in `mutations.ts`, queries in `queries.ts`, validators in `validators.ts`

## Dependencies

Dependency updates are a manual pass; there is no version-update bot. pnpm's
`minimumReleaseAge` in `pnpm-workspace.yaml` holds every new version back for 7
days, except `@vllnt/*`. GitHub's own security alerts and Dependabot security
updates stay on.

## Pull Requests

- Target `main`
- One logical change per PR
- Include tests for new behavior or bug fixes
- Ensure all checks pass: `pnpm typecheck && pnpm lint && pnpm test:coverage && pnpm build`
- Then run `pnpm test:package`: it installs the packed tarball into a temp consumer
  project, type-checks every entry point under NodeNext and Bundler resolution, and runs
  the docs contract (`scripts/check-documentation.mjs`), which also type-checks the README
  and `docs/API.md` examples against the installed package

## Releases

Maintainers only. Every publish runs in `.github/workflows/publish.yml` with npm trusted
publishing and provenance; nothing is published from a local machine.

- Canary (`@canary`): every push to `main` publishes one, built from that commit; you can
  also run the workflow manually on `main`. It never moves `@latest`.
- Stable (`@latest`): merge a PR that sets `package.json` `version` and adds a matching
  `## [X.Y.Z]` entry to `CHANGELOG.md`, then push the tag `vX.Y.Z` on that `main` commit.
- Changelog notes for the next version go under `## [X.Y.Z] - YYYY-MM-DD`, dated with the planned
  release day, with `package.json` `version` already set to `X.Y.Z`. No heading says `Unreleased`;
  `pnpm lint` enforces both through `check:release`.
- If the release happens on a later day, refresh that date in a PR before pushing the tag. The
  CHANGELOG ships in the tarball, and the publish workflow refuses any other heading for the tagged
  version.

## Reporting Issues

Use [GitHub Issues](https://github.com/vllnt/convex-suppression/issues). For security vulnerabilities,
see [SECURITY.md](./SECURITY.md).
