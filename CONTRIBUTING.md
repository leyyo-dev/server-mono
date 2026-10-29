# Contributing

Leyyo monorepo of the HTTP server (the leyyo `prv` and `mon` rules). The base package of the
`http-server` area, `@leyyo/server` (the contract, the server, the router, the function platforms
and the shared provider tests), lives in `workspaces/base`; every provider lives in
`workspaces/{role}` and is published as `@leyyo/server-{role}`; a cloud has one package
(`workspaces/aws` is `@leyyo/server-aws`). The root `workspaces` field lists them in build order.
`commands/` holds shared scripts copied verbatim; never edit them.

## Dependencies

- `@leyyo/core` comes from the registry (leyyo/common-mono publishes it). It and `@leyyo/server`
  are peer dependencies of every provider, and dev dependencies for its own tests;
  `@leyyo/server` is linked from `workspaces/base` (`"*"`).
- The framework or SDK of a provider is installed by that provider only and re-exported from it.
- Inside this repository packages resolve to their source through the `@leyyo/server-mono`
  condition (tsconfig `customConditions`, Vitest `resolve.conditions`), in builds to `dist/`.
  Every Leyyo monorepo has its own condition, so packages of another one resolve to their `dist/`.

## Code

The code rules of leyyo/common-mono's `CONTRIBUTING.md` apply here as they are: English, JSDoc on
every export, `.ts` extensions in relative imports, `import type`, full strictness, no `any`,
standard TC39 decorators, `@leyyo/core` imported first.

## Tests

- Vitest; tests live in each package's `test/` folder as `*.test.ts`, with hierarchical ids
  (`[1.1.2] ...`).
- Every provider runs the shared provider tests: `serverSuite` of `@leyyo/server/testing`.
- Test runs are quiet: console output shows only for failing tests, and test workers write
  nothing to stdout (`vitest.setup.ts`).

## Before committing

`npm run check` must pass. Every commit raises the version, the same in every workspace: run
`npm run version:bump`. The pre-commit hook refuses a commit whose version is not greater than the
one in `HEAD`.
