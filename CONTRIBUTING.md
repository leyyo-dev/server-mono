# Contributing

Leyyo monorepo of the HTTP server (the leyyo `prv` and `mon` rules). The base package of the
`http-server` area, `@leyyo/server` (the contract, the server, the router, the function platforms
and the shared provider tests), lives in `workspaces/base`; every provider lives in
`workspaces/{role}` and is published as `@leyyo/server-{role}`; a cloud has one package
(`workspaces/aws` is `@leyyo/server-aws`). The root `workspaces` field lists them in build order.
The developer tools come from the global leyyo CLI (`npm i -g @leyyo/cli-runner`, the leyyo `cli` rule); nothing a CI runs needs it.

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

- `/leyyo/` below the context path is Leyyo's (leyyo/common-mono `docs/hooks.md`, section 1;
  refused for other controllers since 2026-11-08).
  `reservedPath` (`src/server/reserved-path.ts`) checks it in `HttpServer.mount` (controllers),
  `HttpServer.addRoute`, and in the provider's own `addRoute` and `addUpgrade`, so a package that
  hands a route to the provider directly is checked too: `leyyo.http.reserved-path` unless the
  owner's FQN starts with `leyyo.`. A provider implements `mountRoute`; `addRoute` checks first.
  A Leyyo package that serves a path there gives its class an FQN in its own scope
  (`@Fqn('leyyo.{area}.{Name}Controller')`) and passes it as the route's `owner`.
  The `leyyo.` scope is not enforced by `@leyyo/core` (decided 2026-11-11): an application could
  give its own class a `leyyo.` FQN, but that is not a security boundary (its code runs in the same
  process anyway), and enforcing it would need the file of every class at decoration time. The
  owner check only catches mistakes; a `leyyo.` FQN in an application is a review finding.
- A raw path (`addRawPath`, server-675) hands the requests of a path prefix to a library before
  any routing. Every provider on `node:http` calls `takeRawRequests(server)` once, right after it
  made its server and before `applyTimeouts` / `applyLimits`: it wraps the `'request'` listeners
  the server has then (the framework's), so the listeners added later (the pending-header count,
  the watch of the answers for a drain) still see every request. A new provider on `node:http`
  calls it too; `serverSuite` checks it (server-t663).
- Every error answer goes through `errorReply` (`src/server/errors.ts`): the handlers' errors
  and the providers' own (no route, a body that cannot be read). It asks the error filters
  (`src/server/error-filters.ts`: the route's, the controller's, the application's), then answers
  the standard body with the error's name as the status text and the headers the error asked for
  (`errorHeaders.of` of `@leyyo/core`: `WWW-Authenticate` of a 401, ...). Error filters are HTTP only
  (decided by the user, 2026-11-11); a broker reply, gRPC and GraphQL keep their own answers.
  They are synchronous, so a provider never waits for an error answer. The `error` event of a
  server-sent event stream asks them too (`HttpErrorCase.isStreamEvent`), but only the body of
  their answer is sent: the stream's status and headers are gone already.
- A lazy controller (`@Lazy() @Controller`) is mounted from its record
  (`lazyRecords.of('controller')`; `_mountRecord` of `src/server/server.ts`), after the controllers
  loaded at start; each route of the provider holds `RouteVersion`s, whose `load()` loads the class
  through `lazyHost` on the first call and mounts its routes then (`_prepareLazy`:
  `compileHandler`, `routeChecks`, the upload storage). The record's `data` is the argument of
  `@Controller` (`options`) and its `routes`, each with `member`, `method`, `path`, `version` and,
  when set, `isEventStream`, `uploadStorage` and `bodyLimitBytes` (the limit of the route until
  its class loads, server-633), sorted by `routeKeyOf`; `_recordDataOf` builds the
  same from a loaded class for `lazyRecords.verify`, and leyyo/cli-mono's `generateLazy` writes it.
  What needs the class (input sources, security, signed links, body writers, error filters) is
  checked at that first call, never at start. `httpServer.loadLazy()` runs the same load for every
  lazy controller (`_lazyLoads`, filled by `_mountRecord`) for what is built from every controller
  when it is asked for (the OpenAPI document of leyyo/doc-mono); a failed load is logged, never
  thrown.

- A route whose handler method or controller class carries `@Deprecated` of `@leyyo/core` (the
  method's wins) sends `deprecations.toHeaders` (`Deprecation`, `Sunset`,
  `Link: rel="successor-version"`) with every answer, errors included (`routeDeprecation`,
  `src/server/route-deprecation.ts`); `Link` joins the handler's own `Link`. The headers are looked
  up once in `_mountRoute`, so a lazy controller's at its first call. A deprecation without days
  sends none (common-230, decided 2026-11-28).
- **An HTTP server attached after the host mounted is refused, not joined** (record-39 of
  leyyo/common-mono's `docs/todo.md`; decided by proposal 2026-12-23, by the session that works the
  todo, not by the user yet). `HttpServerHost` mounts at `@OnReady` and listens at `@OnServe`;
  `httpServer.mount` returns `undefined` without a server and without controllers, so a server
  attached later was never mounted, never listened and was never closed (`_needsClose` stayed
  false), without a word: the late-attach trap of the data sources, one stage later.
  - **Refuse.** That `attach()` throws `DeveloperError` `leyyo.http.late-server`, whose fix says to
    attach before the start or in a bootstrap hook. The data-source hosts, the WebSocket and gRPC
    servers and the MQTT broker join a late one; this area cannot: other packages add their
    routes to the server at `ready` (the document hosts of leyyo/doc-mono, the WebSocket upgrades,
    gRPC-Web, `WebHost` of leyyo/app-mono) and cannot add them later, and a framework such as
    Fastify takes no route after it listens, so a joined server would come up without those
    routes.
  - **Where.** `onAttach` of the area (`provider.defineArea`, `src/server/provider.ts`) tells
    `httpServerAttachWatch` (`src/server/attach-watch.ts`, not exported from the package). The
    host watches from the end of its `start` (after the mount, with or without a server) to its
    `stop` (`@OnDrain`, and `@OnShutdown` for a start that rolled back); never in the worker of
    an isolated controller, where it mounts nothing. `testResets` ends every watch. The base does
    it all: no provider package has code for it.
  - **What holds by the order of the hooks.** The host has no bootstrap hook, so every bootstrap
    hook is in time (server-t677); so is a ready hook ordered `before: [HttpServerHost]`
    (server-t678). A ready hook after the host (server-t679), a serve hook and the running
    application (server-t680) are refused. Where a server was attached in time the watch never
    fires: the area holds one provider, and the core refuses the second before the area is told
    (server-t682).
  - **The refused server stays in the area**, as the core keeps a provider whose `onAttach` threw.
    Consequence: `provider.find(HttpServerProvider)` gives a server without routes that does not
    listen, `httpServer.addRoute` would hand it a route nobody reaches, and the host does not
    close it (nothing was opened). Accepted: the error is a developer error that fails the start
    or the call that attached, not a state to go on from.
  - A hand mount (`httpServer.mount()` in a test) sets no watch: only the host refuses.
- **The platform catalog's start check runs from `@leyyo/server`, for every server package**
  (server-34; decided by the user, 2026-12-23). `@leyyo/platform` (`workspaces/platform`) adds a
  lifecycle extension at its import (`leyyo.platform.check`), which runs `platformCheck.check()`
  once per start of the application, whatever the number of its servers. `src/index.ts` of
  `workspaces/base` imports it (a peer dependency of `@leyyo/server`), so Express, Fastify, Koa,
  Hono, Elysia, fetch, `node:http` and the clouds all run it and no provider imports
  `@leyyo/platform`: one writer. A new provider gets it with `@leyyo/server` and runs
  `platformSuite` of `@leyyo/server-testing` (server-t686 to server-t688). Until then only
  `@leyyo/server-node` imported it.
  - **The presets name only the client header, for good** (decided by the user, 2026-12-23): Fly,
    Heroku, Railway and Render publish no address range of their proxies, and an invented one would
    let a client choose its address. Until a deployment sets `CALLER_IP_TRUSTED_PROXIES` the
    caller's address is the proxy's; the answer is the start warning
    `leyyo.platform.proxy.untrusted`, which names the key and says whose address the caller has.
    It is given only where the platform's variable is set, so a developer machine stays quiet.
  - `leyyo.platform.preset.unread` (decided by the session that works the todo, 2026-12-23, not by
    the user): a preset imported while `@leyyo/caller-ip`, the only reader of its header, is not
    loaded. The check asks `packageGuard.has('@leyyo/caller-ip')` (the registration that package's
    guard makes), so `@leyyo/platform` does not depend on it.
  - The key counts as set from the environment or from the loaded config (`config.report()`, the
    line of the key `filled`), so a config file is seen too; the report has the line only when
    `@leyyo/caller-ip` is loaded, which is when the key is read at all.
  - `PlatformEntry.deployFiles` holds the platform's own files in a project folder (data only);
    the table of leyyo/cli-mono (`DEPLOY_FILES` of `local/platform-presets.ts`) can read it.

- Work per request is done only for what somebody reads (prd.11; decided by the session that
  works the todo, 2026-12-23): the time of a request is taken only when a metrics package, the
  access log or `serverTiming` reads it (`httpServerMetrics.isOn`, `accessLog.isOn`), the loop
  watch counts only while it runs, and an object only an error path needs is made on that path.
  A change of the request path (`HttpServer._handle` to `_answerRoute`, `HttpFunctionProvider.dispatch`,
  `NodeHttpServerProvider.serveRouted`, `HttpRouter.match`) is measured with `npm run bench` before
  and after, back to back; the numbers, the method and what is left are in `docs/design.md`.
- A bench (`bench/*.bench.ts`, `vitest bench --run`, rule `tst.3`) is not a test: it is typed and
  linted, never part of `npm run check`, and calls no `$test` method. One that needs a fresh
  state runs the built packages in a worker thread (`bench/fixtures/fresh-start.ts`), with
  `execArgv: []` so the runner's loader and source maps are not what is measured.

## Tests

- Vitest; tests live in each package's `test/` folder as `*.test.ts`, named by their id
  (`[server-t12] ...`, numbers from `commands/next-id.cjs` of leyyo/common-mono).
- `describe`/`test` are imported from `vitest` (never `it`); assertions use `node:assert`
  (`import { strict as assert } from 'node:assert'`), and `testMatch` of `@leyyo/core/testing`
  where it has no form (`same`, `like`, `error`, `anyOf`, `text`, `someOf`). Never Vitest's
  `expect`; ESLint asks for `test` and for an assertion in every test.
- Every provider runs the shared provider tests: `serverSuite` of `@leyyo/server-testing`, and
  `platformSuite` (the start check of the platform catalog through the package).
- Every provider with a `handler()` (a function) runs `entryRun` of `@leyyo/server-testing` on
  a function of its `test/entry` folder, and its `handler()` calls `functionEntry.useAssets()`
  (`@leyyo/server-cloudflare` calls it without the test: workerd reads a bundle, which it leaves).
- Every package runs `guardSuite` of `@leyyo/server-testing`; the handler tests of the function
  platforms take their controller from `defineEchoController()` of `@leyyo/server/testing`.
- The tests of the base share `OrderIdDto` and `memoryServer(controllers)` of `test/fixtures.ts`.
- Config sources, thrown errors, waiting and a lifecycle of its own come from `testTool` of
  `@leyyo/core/testing`, also in `serverSuite` and `guardSuite`; never copy them into a test file.
- A test removes the temporary folders it writes and stops what it starts in `afterEach`,
  `afterAll` or `onTestFinished`, never on its last line; it waits for a condition with
  `vi.waitFor`, not a loop of sleeps.
- Test runs are quiet: console output shows only for failing tests, and test workers write
  nothing to stdout (`vitest.setup.ts`).
- A run against the real servers is recorded in `docs/real-runs.json`: every suite gated on a
  server's keys says what it runs against (`vitestKit.useRealRun(...)` of `@leyyo/test/vitest`,
  first in its `describe`). Record with a full run, the server keys set and `LEYYO_REAL_RUNS=1`
  (`LEYYO_REAL_RUNS=1 npm test`), never with a filter (`-t`, one file): the line counts the tests
  that ran. Without the switch nothing is written.

- `npm run test:dist` runs the same tests against the built packages (`leyyo publish` runs it
  after the build). A test of an internal module (one the package does not export) reads the
  source copy, which under `dist` is not the one the built server uses: such a test is
  `test.skipIf(IS_DIST)` (`process.env['LEYYO_TEST_MODE'] === 'dist'`) and loads the module with
  `await import(...)`, never with a static import beside the package (`server-t641`).

## Before committing

`npm run check` must pass. Packages version on their own: every commit raises the version of each package it changes and leaves the others as they are. Stage the files (`git add`), then `leyyo commit "<message>"` raises the build number of the changed packages when needed (`leyyo bump minor -w <workspace>` and the like for a bigger step). The pre-commit hook (`leyyo guard`) refuses a commit that leaves a changed package at its version in `HEAD` or moves the version of a package that did not change. `leyyo publish` publishes to Verdaccio.
