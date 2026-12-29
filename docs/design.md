# Design notes of leyyo/server-mono

The decisions that are rules of the code are in `CONTRIBUTING.md`; this file keeps what was
measured and what was decided from it, each section with its date.

## What a request, a route and the first minute cost (2026-12-23)

Decided by the session that worked the todo (server-532, server-533, server-562), not by the user.

### How it is measured

`npm run bench` (`vitest bench --run`) runs the benches of `workspaces/base/bench` and
`workspaces/node/bench`. They are not part of `npm run check`: a number depends on the machine and
on what else runs on it.

| Bench                              | What it times                                                                                                                                                                              |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `base/bench/request.bench.ts`      | a later request through the memory server, in the process of the bench (the source, as Vitest transforms it): a GET of one record, a GET of a list of ten, a POST of a body of five fields |
| `base/bench/start.bench.ts`        | start to first answer with 10, 100 and 500 routes: decorating the controllers, mounting them, the first call; a fresh isolate (a worker thread) per round                                  |
| `base/bench/first-minute.bench.ts` | the first call of the process, of a second and a third route, and the 600 requests after them (a minute at 10 requests a second, without the idle time between them)                       |
| `node/bench/request.bench.ts`      | the same three requests through `node:http`: the server on a thread of its own, one kept-alive connection on the loopback, a whole round trip                                              |

- The start, first-minute and `node:http` benches run the **built** packages (`npm run build`
  first; they are skipped without a `dist`), bundled once with esbuild into
  `node_modules/.cache/leyyo-bench`. A worker started from the test runner would otherwise load
  the source through the runner's loader with source maps, where a provider's `create()` alone
  costs 17 to 30 ms (it reads a stack, see "What is left"), and would measure the loader.
- The bench application (`bench/fixtures/shop.ts`) is a resource of five routes (list, one,
  create, change, remove) over a DTO of six fields, repeated; `@Public()`, no middleware.
- A bench file calls no `$test` method (ESLint: only tests do), so a fresh state is a fresh
  isolate, not a reset.

### The numbers

Apple M3 Max (16 cores, 64 GB), macOS 15.2, Node.js v26.12.1, `@leyyo/core` 2.0.271. The machine
was shared with other work the whole day: load average 13 to 18 at the runs below unless a row says
otherwise, so every number is an upper bound and the pairs were run back to back at the same load
(`git stash` for "before"). Runs: Vitest's bench default for the request benches (about 130,000 to
200,000 samples a row in process, 10,000 to 26,000 through `node:http`), 12 fresh isolates a row for
the start and the first minute, 15 fresh processes a row for the start pairs, 2 runs of each bench
before the change and 2 after.

A later request, memory server (µs; "built" is the `tsc` output in a plain Node.js process, the
median of 3 × 200,000 requests after a warm-up; "bench" is `request.bench.ts`, the mean):

| Request     | built, before | built, after | bench, before | bench, after |
| ----------- | ------------- | ------------ | ------------- | ------------ |
| GET one     | 4.49          | 3.68 (−18 %) | 6.8           | 5.0 (−26 %)  |
| GET list    | 5.80          | 5.06 (−13 %) | 7.6           | 6.0 (−21 %)  |
| POST create | 6.86          | 5.88 (−14 %) | 9.0 to 9.6    | 7.4 (−20 %)  |

The bench is slower than the built package because Vitest's transform keeps function names
(esbuild's `keepNames`): every closure made per call then costs a `defineProperty`. An application
bundled with `keepNames` pays the same; the four closures a route answer made per request were
10 % of its request there and are gone (below).

A later request through `node:http` (a round trip on the loopback, the client included):

| Request     | mean, before | min, before | server CPU per request, before | after                                    |
| ----------- | ------------ | ----------- | ------------------------------ | ---------------------------------------- |
| GET one     | 38 to 39 µs  | 23.5 µs     | 29 to 31 µs (22 µs user)       | 28.7 µs CPU in one run: inside the noise |
| GET list    | 41 µs        | 26.8 µs     |                                |                                          |
| POST create | 47 to 51 µs  | 31.2 µs     |                                |                                          |

Start to first answer (ms, built packages; "isolate" is `start.bench.ts`, "process" a fresh Node.js
process with the modules loaded, median of 15):

| Routes | isolate, before | process: decorate + mount + first call, before | after                |
| ------ | --------------- | ---------------------------------------------- | -------------------- |
| 10     | 9.4 to 9.6      | 0.77 + 5.13 + 3.87 = 9.8                       | 0.76 + 5.07 + 3.85   |
| 100    | 17.7 to 18.1    | 3.64 + 11.06 + 4.05 = 18.8                     | 3.71 + 10.96 + 3.95  |
| 500    | 41.1            | 9.01 + 30.49 + 4.57 = 44.1                     | 8.28 + 29.13 + 4.26  |
| 1000   |                 | 14.39 + 57.83 + 5.22 = 77.4                    | 13.01 + 52.35 + 4.95 |

So a route costs 58 to 93 µs at start (17 to 30 µs to decorate, 50 to 70 µs to mount), on a floor
of about 9 ms (5 ms the first mount, 4 ms the first call), and about 24 KB of heap (23.8 MB at 10
routes, 35 MB at 500, 50 MB at 1000; RSS 108, 137 and 159 MB). The "after" row was run at load 16,
the "before" row at load 20 to 30, so the 4 to 9 % between them at 500 and 1000 routes is at the
edge of the noise; the cut itself (one compile of a route's path for its three routers) is 4 of the
50 µs of a mount in the profile.

The first minute (built packages, memory server, 20 routes; `first-minute.bench.ts`):

| Row                                | before          | after                     |
| ---------------------------------- | --------------- | ------------------------- |
| the first call of the process      | 3.9 ms          | 4.0 ms                    |
| the first call of a second route   | 0.74 ms         | 0.76 ms                   |
| the first call of a third route    | 0.26 to 0.30 ms | 0.25 ms                   |
| a later request, the median of 600 | 21.2 µs         | 19.7 µs                   |
| a later request, the 99th of 600   | 0.135 ms        | 0.129 ms                  |
| the 600 later requests together    | 16.4 to 16.5 ms | 15.4 ms (14.1 at load 18) |

The "after" column was run at load 23 to 27 (the isolate start bench then: 9.6, 18.0 and 41.3 ms, as
before); the first calls did not change beyond the noise.
A real minute through `node:http` at 10 requests a second (one run each, load 21 to 24): first
calls 6.5 / 1.5 / 1.6 ms; p50 0.52 ms before and 0.50 ms after, p99 4 to 5 ms; the process used
0.55 s of CPU in the minute, 0.20 s of it before the first second ended; RSS 95 to 116 MB, heap
21 to 26 MB, neither growing. A request that arrives every 100 ms costs 0.5 ms where a request
in a row costs 0.035 ms: the processor's caches and the socket wake-up, not work of the server
(the profile of the minute is 97.5 % idle; the timers and the tick of the loop watch are 0.14 %).

### Where the time goes

A GET of one record through the memory server, built, before (share of the samples):
`@leyyo/core` 37 % and, driven by it, `AsyncLocalStorage.getStore` 5.5 % and `enterWith` 4.2 %;
garbage collection 7.6 %; this repo 23 % (`server.ts` 9.8, `memory.ts` 6.4, `function.ts` 2.6,
`router.ts` 2.4); `performance.now` 2.9 %; `randomUUID` 1.5 %. After: this repo 16 % (about
0.6 µs of 3.7), core 45 % and the storage 12.5 %.

Through `node:http`, of the 22 to 23 µs of busy CPU a request: `writev` 17 to 24 %, the rest of
Node.js's HTTP server most of the remainder, core 19 to 20 %, this repo 14 % before and 9 % after.

A mount of 1000 routes (50 ms): `_mountRoute` 32 ms, of it the input shape 13 ms (core's
`fieldsOf` 8 ms and `decoratorsOf` → `_checkConstraints` 3 ms), core's `compileHandler` 11.6 ms,
the route checks 3.5 ms; the routers 7.4 ms; `routesOf` 4 ms; the claim of the path 2.5 ms.

The first call of the process (3.5 to 4.5 ms) has no large item: it is the first run of a few
hundred functions, about 55 % of them core's; the largest single one is core's config section of
the first `@Injectable` read (2.5 ms `_sectionOf`, 2.5 ms `_build` at import, not in a request).

### What was cut

Each is work per request for something nobody reads (prd.11), or work done twice:

- **Time taken only when it is read.** `performance.now()` twice, the labels and the calls of the
  metrics and the access log ran for every request; now only when a metrics package is plugged in
  (`httpServerMetrics.isOn`), the access log is on (`accessLog.isOn`) or `serverTiming` is set.
- **The loop watch counts only while it watches**, and keeps one entry per route (two lookups a
  call) instead of a map entry and a set entry made and dropped per call.
- **`HTTP_RESPONSE` is an object of a class** (`AnswerControl`) whose setters are made when they
  are read, not four closures, an array and a bag per request. Taken off the object
  (`const { setHeader } = response`) they work as before (server-t699).
- **The match cache is asked once** (`get`, a miss kept as `null`), and moves an entry to the
  young end only once the cache is more than half full: below that nothing can be dropped, so the
  order is not needed (server-t694).
- **The sources read elsewhere** (`InputReading.elsewhere`) are a set made at mount, not per
  request; **no query** is answered without parsing; **the maintenance check** returns before
  anything when no route is held.
- **The memory server** lowers the header names in one loop and splits the path by index, without
  `Object.entries`, `fromEntries`, `split` and a spread (server-t697).
- **Fewer promises a call**: `_handle` is not `async` (it rejects as before), the function
  provider reads no body and buffers no stream through an `await` when there is none, and the
  objects only an error path needs are made there.
- **`replyHeaders`** copies in one loop and `writeReply` adds its two headers to that copy
  (server-t698).
- **A route's path is compiled once** for the routers it goes into (the server's, the provider's
  and the one of its paths): `compiledOf` keeps it by the route object (server-t695).

Tries that brought under 2 % and were dropped (the stop rule of the work): `NODE_COMPILE_CACHE` for
the first call; caching the trust settings of a call (they are read from config per request on
purpose); a lazy abort signal; a string body in `writeReply` (decided the other way in server-t530).
After the cuts no line of this repo is above 0.4 % of a `node:http` request.

### One run of the context a request (`@leyyo/core` 2.0.276, later on 2026-12-23)

Decided by the session that worked the todo (server-532), not by the user.

What a call leaves in its context for its answer (the language a middleware set, the `return`
preference of `Prefer`, whether the call applied a preference) was read in a second run of the
call's context once `invoke` had answered (`inScope(callAfter)`). `HandlerPlan.invoke` of
`@leyyo/core` 2.0.276 takes a third argument, `after(ctx)`, which the core calls in the call's
context when the call ended (of a stream: before it is read). `_answerRoute` passes
`readCallAfter`, one function for every request (no closure): it finds the call's `AnswerControl`
through `ctx.find(HTTP_RESPONSE)` and keeps the read on it (`AnswerControl.after`); the answer
takes it from there. So `@leyyo/server` needs `@leyyo/core` `^2.0.276`.

- A call that failed in `prepare` before it got its control (a deadline that passed) keeps
  `NO_CALL_AFTER`; nothing reads it there, an error answer never did.
- `asl.capture()` stays: the error answers (`errorIn`), the work of a stream (`runnerIn`) and
  `Preference-Applied` of an honored `return` (`applyReturn` writes to the context) still run in
  the call's context, each only on its path. A plain answer without `Prefer` enters no context
  after `invoke`.
- The read is made for every call, also one that ends in an error (three reads of the context,
  one small object); before, an error answer skipped it.
- `_answerRoute` is the only caller of `plan.invoke` in this repository; the function providers
  and the frameworks go through it.
- server-t704 to server-t707: the plain answer (two calls at once keep their own), a stream, an
  error of the handler, an error in `prepare` and a refused call.

Measured as above (Apple M3 Max, Node.js v26.12.1, three runs each, load average 10 to 13 for the
built rows and the pairs, 16 to 20 for the first two bench rows; an upper bound). "built" is the
`tsc` output bundled without `keepNames` in a plain Node.js process, the median of 3 processes,
each the median of 3 × 200,000 requests, the three versions run in turn; "bench" is
`request.bench.ts`, the mean, the last two columns three `git stash` pairs back to back (the first
column three runs before `npm update`, not interleaved with the others). µs a request:

| Request     | built, core 2.0.271 | built, core 2.0.276 | built, with `after` | bench, core 2.0.271 | bench, core 2.0.276 | bench, with `after` |
| ----------- | ------------------- | ------------------- | ------------------- | ------------------- | ------------------- | ------------------- |
| GET one     | 4.77                | 4.57 (−4 %)         | 4.27 (−7 %)         | 4.68                | 4.40                | 4.23 (−4 %)         |
| GET list    | 5.87                | 5.64 (−4 %)         | 5.42 (−4 %)         | 5.69                | 5.37                | 5.20 (−3 %)         |
| POST create | 6.96                | 6.64 (−5 %)         | 6.56 (−1 %)         | 6.75                | 6.45                | 6.30 (−2 %)         |

The percentages of a "with `after`" column are against the core 2.0.276 column beside it. So the new
core alone gives 0.2 to 0.3 µs a request (4 to 6 %) and the read through `after` another 0.1 to
0.3 µs (2 to 7 % built; the runs of one row spread by up to 0.5 µs, so the POST row is inside the
noise). Through `node:http` (one run with `after`, load 10: mean 33 µs GET one, 36 µs GET list,
41 µs POST) the gain is far below the spread and was not compared.

### What is left, and where

In `@leyyo/core` (leyyo/common-mono; nothing of it was changed from here):

1. 43 `AsyncLocalStorage.getStore()` a request, 24 of them from the writes of the call context
   (`defineAslRules`: the check of a field reads the frame two or three times, then `set` reads
   it again; `httpCall.setAll` writes three fields, each on its own): 5.5 to 5.9 % plus 3.2 to
   3.7 % in `set`.
2. ~~Two `als.run` a request~~: one since `@leyyo/core` 2.0.276 (below, "One run of the context a
   request").
3. `headerAliases.find` lowers and scans every header when the plain name is absent, though the
   server gave the names in lowercase already: 1.4 to 2.4 %.
4. `randomUUID` for the correlation id: 1.5 % a request, and 0.5 to 0.6 ms at its first call.
5. Three `performance.now()` a call in core itself.
6. `ProviderSetup` → `check` → `_callerPackage` reads an `Error` stack at every provider
   `create()`: 0.33 ms in a plain process, 17 to 30 ms with `--enable-source-maps` or a loader
   that keeps source maps (tsx), where the stack parses core's source map.
7. At start, per route: `fieldsOf` / `buildField` (8 µs), `compileHandler` (11.6 µs),
   `decoratorsOf` → `_checkConstraints` (3 µs), and the 17 to 30 µs of decorating.

In Node.js: `writev` and the HTTP parser and writer (most of a `node:http` request), the first run
of every function (the first calls), garbage collection (7.6 %).

## `@Signed` secures its route by itself (2026-12-23)

`@Signed` was tagged `security` and `route-only`, without `secures-itself`, the tag `@leyyo/core`
and `@leyyo/security` read for a rule that checks the caller without a security layer
(`@VerifyWebhook`, `@PaymentWebhook`, `@SmsReports`). Two defects followed, both against its own
JSDoc ("a signed route needs no `@Public` or other security middleware"):

- With `@leyyo/security` loaded, a route with `@Signed` stopped the start with
  `leyyo.security.auth.no-authentication` unless `@Authenticate` was in its chain (with or
  without `@Public()`), and with `@Authenticate` the link from an email answers 401.
- `@leyyo/core` counted a `@Signed`-only route as one a security layer would guard, so an
  application whose only closed routes are signed links was warned `leyyo.core.security.none`.

`@Signed` now carries `security`, `secures-itself` and `route-only` (server-t708).

- **What reads the tag.** `securityNeeds` of `@leyyo/core` (no `leyyo.core.security.none`,
  server-t709) and `callerRules()` of `@leyyo/security` (later than 2.0.48: no `@Authenticate`
  asked for). Nothing in this repository reads it: the server's own count
  (`routeChecks.securityProblemOf`, `leyyo.server.route.unsecured`) reads `security`, which
  `@Signed` had and keeps, and neither the route list, the access log, the metrics nor the check
  of a memory store (`signedLinkProblemOf`, by the FQN) read a tag of it. No other rule of this
  repository is tagged `security`.
- **Under an `@Authenticate` of the whole application a signed link needs `@Public()`**, as a
  webhook does (decided by proposal (2026-12-23), by the session that works the todo, not by the
  user yet). The other choice, a self-securing route that drops the application's `@Authenticate`
  by itself, was not taken: in `@leyyo/core` only a decorator tagged `opens-security` drops
  security middleware of the levels above (`@Skip` is refused for it), so a route never loses a
  rule without a line that says so; `secures-itself` only says that the rule needs no layer. It
  would also need a change of the core's plan and of the three siblings. `@Public()` drops the
  application's and the controller's rules that ask for a caller and never `@Signed`, of any
  level (server-t710); without `@Public()` the link is asked for a user and answers 401
  (server-t711).
- **`@Signed()` on a controller** (changed 2026-12-24, with `@leyyo/core` 2.0.277):
  `@Public()` goes on the controller or on a method, with the same result. An opener drops the
  rules that ask for a caller (tagged `security` only) of the levels above it and never a rule
  tagged `secures-itself`, whatever level it was put on; so a method's `@Public()` under the
  controller's `@Signed()` keeps the signature check and only takes the user away: 403
  `UrlSignatureMissingError` unsigned, 200 signed (server-t710, server-t712 with stand-ins of the
  two decorators, server-t713 with the real `@Public` and `@Authenticate` of `@leyyo/security`
  2.0.49). Up to core 2.0.276 the method's `@Public()` dropped the controller's `@Signed` too and
  the route was silently open; server-t710 asserted that and was corrected. `@Skip(Signed)` is
  refused (`leyyo.core.middleware.skip-security`): a route of a signed controller that must be
  open moves to another controller, or `@Signed()` goes on each route that needs it. The peer
  floor of `@leyyo/core` is `^2.0.277` for it.

## When a memory store of signed links is checked (2026-12-23)

Rule `prd.12` (a setup leyyo does not prefer runs by a stated reason). A memory store of signed
links (`signedLinks.attachMemory`, or the `main` made when none is attached) keeps its marks in the
process: a restart or a second pod would take a used link again. In `development` and `test` it is
the developer warning `leyyo.http.signed.link.memory`; elsewhere it needs a reason, the option
`memory: { reason }` or `SERVER_SIGNED_LINK_MEMORY_REASON`, else it is refused with
`leyyo.http.signed-link.memory-refused`. Two things changed on 2026-12-23, both as in the outbox
(`_checkMemory` of leyyo/outbox-mono):

- The reason is the first text that is not blank, the option then the variable. Before, a blank
  option (`memory: { reason: '' }`, an unset value passed through) hid the variable
  (server-t701).
- The check ran only where the server mounts a route of `@Signed({ once: true })`. A link made for
  one use is marked on a plain `@Signed()` route too, a store of another name than `main` was never
  asked, and a process that never starts a server (a script that calls `signedLinks.consume`) has
  no start to fail at: all three kept marks in memory outside development and test unchecked. Now
  `signedLinks.get(name?)`, which `consume` goes through, checks a memory store at its first use.
  A store that passed is marked (a `WeakSet`), so it is checked and logged
  (`leyyo.http.signed.link.memory.exception`, with the reason and a `hint`) once, and a later use
  costs one lookup; a refused store is asked again by the next use. Before the config stage
  (`config.isLoaded` false) the variable cannot be read, so the check waits, unmarked, for the
  start or the next use. `signedLinks.find` makes no store and checks none (server-t702).

## The 408 of slow headers is answered in the application's context (2026-12-23)

Since common-1892 (2026-12-18) a Node server listens outside every async context
(`outsideContexts`), so a request carries none of the code that started it. Node's
`'clientError'` then fired with no context either, and the 408 of headers that never arrived
(`answerClientError`, no request yet) was made outside one: core takes "no context" as a caller
inside the platform (`propagation.isFromPlatform`), so the body listed `services`, which an
outside caller never gets, and the application's correlation id was missing from the body and the
warning (found by nvl-t921 and nvl-t923 of the comparison). Now `NodeHttpServerProvider`
`listenOutside(listen)` takes `AsyncLocalStorage.snapshot()` of the context it is called in, then
listens outside; the 408 without headers runs in that snapshot. Requests still start outside it
(server-t638 holds). Fastify listens itself and wraps its listen in the same method, so both
kinds share one fix. A slow body is unchanged: a context of its request (server-t556). Test:
server-t703, in the shared suite, so every Node provider runs it.

Changed 2026-12-24: the same for every line the server writes about an event of its own.
`'drop'` (connections past `maxConnections`), `'connection'` (past `maxPendingHeadersPerAddress`),
`'error'` of the server and an upgrade whose handler threw fire outside every context too, so
their lines had lost the application's context and correlation id since common-1892. They run
through `inListenContext`, as the 408 does. One line stays outside: Koa's debug line "koa reported
an error after the answer", which is about a request, not the server; the Koa package would also
need a newer `@leyyo/server` for it (decided by the session, not by the user). Tests: server-t714
and server-t715, in the shared suite; both fail on the code before on Node, Express, Fastify, Koa,
Hono and Elysia.

## A JSON body of too many keys is refused before it is parsed (2026-12-24, nvl-1018)

Decided by the session that works the `per` items of leyyo/common-mono's `docs/todo.md`, not by
the user.

- **The case.** The comparison with NestJS (vs-nest-mono, input, nvl-t221) sends an order
  with 100,000 more keys (0.95 MB, under the 1 MiB body limit). Leyyo answered 422 (`more than 1000
keys` at `$`) after blocking its event loop for about 25 ms warm (67.5 ms in a fresh process):
  `JSON.parse` 14 ms, then `Object.keys` of the object the input pipeline lists 9 ms. NestJS on
  Express answers 413 in 2 ms before parsing, because body-parser's limit is 100 KB. Counting the
  keys another way (`for...in` with a break) costs the same 9 ms: V8 builds the list either way.
- **The cut.** A route tells the most keys the root object of its JSON body may have before every
  version surely refuses it (`HttpProviderRoute.rootKeyLimit`: `INPUT_MAX_KEYS` and the most fields
  a version takes from another source, the bound `inputOf` already refused past without a copy).
  `readBody` scans a large JSON body (`jsonRootKeys`, `src/server/json-root-keys.ts`) for its
  distinct root keys and stops at the first past the limit; such a body is not parsed, and the
  input gets a stand-in of `limit + 1` keys, each `null`, which the pipeline refuses at `$` with
  the same answer as the whole body (server-t721 compares the two). The bytes stay in `rawBody`.
- **What it cost and saves** (Apple M3 Max, Node.js 24.22.1, a load average of 26 from other work,
  so upper bounds): the request of 100,000 keys through `@leyyo/server-node`, median of 25,
  24.3 ms before, 1.9 to 2.2 ms after. The scan itself takes 75 µs for that body and about 1 ns a
  byte for one it reads to its end (33 µs for 30 KB, against 100 µs of `JSON.parse`).
- **Who pays.** A JSON body of 4 KiB or less pays one comparison. Up to 64 bytes per key of the
  limit (64,000 bytes on the defaults) it pays a read of the route's limit and nothing else: below
  that size the worst body of keys parses in about 2 ms. Only a body larger than that is scanned,
  and an honest one is scanned to its end: about a third more than its parse.
- **When it does not apply** (every body is parsed, as before): the config is not loaded, a version
  of the route takes the request or a value as it is (`@RawInput`, `unknown`), takes the body whole
  (`@Body({ whole: true })`), has an input of a media type of its own (`@InputFor`), runs in a
  worker, or is a lazy controller not loaded yet; the root is no object; a key has an escape the
  scan cannot read.
- **Accepted differences.** Keys are told apart by their bytes, escapes decoded, so a repeat
  counts once as in `JSON.parse`. A body that is broken after the key past the limit is refused as
  too many keys (422), not as broken JSON (400). Middleware that reads `request.body` before the
  input pipeline sees the stand-in; the call is refused at the input either way.
- Arrays and nested objects past `INPUT_MAX_ITEMS` or `INPUT_MAX_KEYS` are still parsed first: their
  limits belong to the fields of the type, which the bytes do not tell.

## The body of a Cloud Run function is read by Leyyo only (2026-12-25, server-mono-gcp-1)

The Functions Framework puts five parsers of `body-parser` before every function, each with a limit
of 1024 MB on the decompressed body, so the limit of a route counted only after the whole body was
in memory. `bodyParsers` already replaced them while the framework builds its server; for a function
of Leyyo (`GoogleFunctionsProvider.handler()`, `register()`) they now read nothing, and `readBody`
reads the request stream within the route's limits.

- **Told by the function, not by the process.** One source may hold several functions, and each
  deployment picks one: a function of the application needs `req.body`. So only the handlers Leyyo
  made are marked (`bodyParsers.own`); any other function, also one that calls `invoke` itself,
  keeps the framework's parsers and the reading of `rawBody`.

## Controllers that open their routes themselves (2026-12-25)

The check of unsecured routes left out every class named `leyyo.*`, then every class whose file is below
a package.json of Leyyo. Neither holds in a bundle, where every file is the bundle's, so a fixed list of
shipped names stood in for it. Now the controller states it: `@Controller({ hasOwnSecurity: true })`.

- **An option, not a decorator**: it is a fact of the controller, read where its other options are, and
  needs nothing new in `@leyyo/core`. `opens-security` would not do, as it also drops the app-wide security.
- **No fallback for older packages**: guessing by name is what let a class of the application pass
  unchecked. The versions that state it are in the README of the base.
- **`/leyyo/` marks the operation, not the class** (the user, 2026-12-26): a controller of any
  namespace serves the routes of a contract of Leyyo it extends (server-t771), so a text server
  outside leyyo mounts `I18nReadApi`. Only the routes the contract declares, by method and path.
- **Left by the name on purpose**: paths under `/leyyo/` (`reservedPath`) and maintenance. The
  playbook's hook server serves `/leyyo/hooks` from controllers of its own with such a name.

## Two differences to NestJS that stay (2026-12-29, server-781, server-782)

Decided by the session that worked the todo, not by the user.

- **A pull stream whose handler keeps events of its own is not counted.** The queue of `events.on`
  or of a shared ticker lives inside the handler's generator, where no runtime can see it, so the
  server can neither bound it nor warn before the reader stalls. It says so once per route when it
  cuts the reader (`eventSource: 'pull'` and the hint to declare `source: 'push'`). Making push the
  default was refused: a reader that pauses would lose events it gets today (server-572).
- **A generator that waits without `ctx.signal` ends at the end of its wait.** JavaScript queues
  `return()` behind a pending `next()`; nothing outside the generator can end its `await`. The
  warning after a second names the route.
- **The RSS of an unread 11 MB answer and the small request on a kept-alive connection.** 14 against
  13.5 MB a client (1.04 times), 0.06 to 0.09 ms. Neither has one cause left to cut: a profile shows
  no function of its own above 0.8 µs. What each request allocates was cut on 2026-12-29 (the
  field rules kept per class, the params of an error copied less).
