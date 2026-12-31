# Changelog

## 2.0.176 (2027-01-01)

server: inject of the memory server streams the body of a @StreamBody route and reads a body by its type (server-t787 to server-t789); the marks of signed links are in leyyo_signed_link_uses

## 2.0.175 (2026-12-30)

server: the call endpoints of the hub name their handler (security-400)

## 2.0.174 (2026-12-30)

test: the hub tests run against MemoryHub of @leyyo/common-testing

## 2.0.173 (2026-12-29)

server: a warning for the routes whose only security is the app's and decides nothing (security-388); access log and vary header do less per request

## 2.0.172 (2026-12-28)

name leyyo list route by its singular word

## 2.0.171 (2026-12-28)

leyyo build and leyyo extract in place of the build chain and leyyo gen (cli-1087)

## 2.0.170 (2026-12-28)

errorI18n of core names the translated error texts; I18n names in the hooks (i18n-150); leyyo extract in the hints (cli-1087)

## 2.0.169 (2026-12-28)

the leyyo files stand in src/leyyo/ and names are FQN.of (fil.2); the system files are the ones every repository shares (tol.3.1); every lint rule of leyyo is on

## 2.0.168 (2026-12-27)

server: the warm-up formats a date first, so the first call that shows one does not load the time zones (nvl-1053, server-t779)

## 2.0.167 (2026-12-26)

server: @Controller and @ErrorFilter typed by their targets (core 2.0.313, common-http 2.0.99; nvl-1039, server-t778)

## 2.0.166 (2026-12-26)

server: the path-param check of the editor reads the base path of @Controller({ path }) (nvl-1039)

## 2.0.165 (2026-12-26)

server: the editor underlines a route whose path and @Path() fields disagree (nvl-1039, server-t775 to t777)

## 2.0.164 (2026-12-26)

server: socketTimeoutMs of .http(...), a connection silent past it is closed (nvl-1059, server-t773, server-t774)

## 2.0.163 (2026-12-26)

server: a second file in a field of one file is a 413 (server-t772); server-t113 on a list field (nvl-1052)

## 2.0.162 (2026-12-26)

server: an SSE answer writes its head at once, with an ': open' comment (nvl-1060)

## 2.0.160 (2026-12-26)

A controller of any namespace serves the routes of a contract of Leyyo it extends under /leyyo/

## 2.0.159 (2026-12-26)

inject() sends an object body as application/json, read as strictly as over the network (test-186)

## 2.0.158 (2026-12-25)

a platform with one entry answers 404 for the internal routes while an internal port is set, and tells the developer once

## 2.0.157 (2026-12-25)

only @Controller({ hasOwnSecurity }) leaves a controller out of the check of unsecured routes, no longer its name or its file

## 2.0.156 (2026-12-25)

@Controller({ hasOwnSecurity }): a ready-made controller states that it decides itself who may call it

## 2.0.155 (2026-12-25)

server: a forced close at the end of the drain no longer ends the outgoing calls of the running requests

## 2.0.154 (2026-12-25)

server: limits, streams and shutdown of the platforms; links to records and sql

## 2.0.153 (2026-12-24)

server: a form that fails once its files are read rejects the read, never the process; fields named after Object.prototype (server-t726, server-t727)

## 2.0.149 (2026-12-24)

A close no longer waits for a connection that never sent a byte (server-722; server-t723)

## 2.0.148 (2026-12-24)

server: a JSON body past the key limit of its route is refused before it is parsed (nvl-1018; server-t718 to t721)

## 2.0.147 (2026-12-24)

A path without a route makes an error without frames

## 2.0.146 (2026-12-24)

server: a request body a handler leaves half read is drained, so its connection is free again

## 2.0.145 (2026-12-24)

the server's own log lines carry the context it was told to listen in (server-t714, server-t715); server-t456 waits for the worker's handler

## 2.0.144 (2026-12-24)

eslint: the key of a developer warning is checked while writing (leyyo/developer-warning-key)

## 2.0.143 (2026-12-24)

a self-securing rule on a controller stays under a method's @Public (core 2.0.277)

## 2.0.142 (2026-12-24)

@Signed secures its route by itself: a signed link starts under @leyyo/security and brings no security.none warning

## 2.0.141 (2026-12-23)

what a call left is read through after of invoke: one run of the context a request (server-532)

## 2.0.140 (2026-12-23)

the per-request cost cut (server-532), the 408 of slow headers answered in the application's context, the signed-link memory reason at first use (prd.12)

## 2.0.139 (2026-12-23)

tests: the loop watch test reads the source only; test:dist passes

## 2.0.138 (2026-12-23)

a hub attached late reads the endpoints again from the package's own registry (prd.11)

## 2.0.137 (2026-12-23)

the platform check runs for every server adapter; untrusted-proxy and unread-preset warnings; deploy files in the catalog (server-34)

## 2.0.136 (2026-12-23)

an HTTP server attached after the host mounted is refused with leyyo.http.late-server; gRPC-Web adds its route at ready (record-39)

## 2.0.135 (2026-12-23)

server: a provider hands the raw requests of a path on (addRawPath), for Socket.IO long polling; the GCP trace fallback is tested (websocket-3, server-28)

## 2.0.134 (2026-12-23)

server: the start logs a line per route on a developer machine, only the count elsewhere (cli-706)

## 2.0.133 (2026-12-23)

server: a path parameter takes a pattern (:id(\d+)) and the last part may be a wildcard (*path), the same on every provider (server-41)

## 2.0.131 (2026-12-19)

server: advice when a handler answers an entity (server-24)

## 2.0.130 (2026-12-18)

server: route index per method, one-frame answer, no per-call closures (server-532, server-533)

## 2.0.129 (2026-12-18)

Listen in the module's async context, so a request inherits no bootstrap stores (common-1892)

## 2.0.128 (2026-12-18)

Read the input type of the request's media type (@InputFor, common-1987)

## 2.0.127 (2026-12-17)

Keep the body limit of a lazy or isolated controller in its record (server-633)

## 2.0.126 (2026-12-17)

Per-route body limits, HEAD and OPTIONS routes; streamed bodies on every provider (server-395)

## 2.0.125 (2026-12-17)

@leyyo/platform: the platform catalog, presets and the start warning (server-34)

## 2.0.124 (2026-12-17)

Optional internal port, isTls on requests, bodiless 204/304, vitestConditions

## 2.0.123 (2026-12-16)

Providers for Koa, Hono, Elysia and Cloudflare Workers; Hono and Elysia listen on Node.js too (server-1, server-2, server-3, server-7)

## 2.0.122 (2026-12-16)

Precognition: a call that only checks its input, 204 or the validation errors (rule-8, server-t605)

## 2.0.121 (2026-12-16)

Compressed request bodies (gzip, deflate, br) are decompressed on every provider, within the body limit (server-338)

## 2.0.120 (2026-12-16)

Server: advice on paths and plain lists, the route running as usual (server-24)

## 2.0.119 (2026-12-16)

Answers outside a route in a call context: preflight, unreadable path and body (server-410)

## 2.0.118 (2026-12-16)

@Upload({ maxCount }): UploadCountError (413) past a field's count (server-500)

## 2.0.117 (2026-12-16)

Tests that ignore their input use @NoInput() (server-331)

## 2.0.116 (2026-12-14)

Add the mounted routes to the application graph (common-151)

## 2.0.115 (2026-12-14)

Prove end to end what only unit tests covered (common-1392)

## 2.0.114 (2026-12-14)

Name the external standards the code follows with @see tags (common-155)

## 2.0.113 (2026-12-14)

Cut per-call work of the server: version 1 without mediaVersion.pick, route label and deprecation kept at mount, stream closures only for streams

## 2.0.112 (2026-12-14)

Read the server's port from SERVER_PORT or PORT (ServerConfig) when .http() gives none

## 2.0.111 (2026-12-14)

Share the listeners of node:http answers; arm the stall timer only with bytes buffered (common-1892)

## 2.0.110 (2026-12-13)

Add @StreamBody: a raw body read as it arrives (HttpRequest.bodyStream)

## 2.0.109 (2026-12-12)

server: httpServer.isWarm while SERVER_SHOULD_WARM_UP runs (server-537)

## 2.0.108 (2026-12-12)

server: warm-up immediates not unref'd, so routes warm without waiting for a timer

## 2.0.107 (2026-12-12)

server: SERVER_SHOULD_WARM_UP makes the controllers after listen (server-537)

## 2.0.106 (2026-12-12)

server: the router splits each route path once (server-533)

## 2.0.105 (2026-12-11)

server: the partial-param check reads route.partialParams of common-http 2.0.74 (common-1289)

## 2.0.104 (2026-12-11)

server: the signed-link memory refusal leads with the one-line reason (common-1872)

## 2.0.103 (2026-12-11)

server: the route warnings of one mount read one stack for their where (server-533; 200 routes mount in 31 ms)

## 2.0.102 (2026-12-11)

server: a route problem makes its error only for a route it closes, and is one .TODO.md entry (its warning); 200 routes mount in 45 against 68 ms

## 2.0.101 (2026-12-11)

server: no byte bound on the linger of a refused body again (BODY_LINGER_BYTES removed): a close mid-write lost the 413 of a fast client

## 2.0.100 (2026-12-11)

server: three await layers less per request (mounted load, content look without files, finish without compression)

## 2.0.99 (2026-12-11)

server: the answer reads what the call left in one context run, no closures per request for it (server-532 cut 4)

## 2.0.98 (2026-12-11)

server: the pull hint of a stalled stream once per route; a refused body lingers at most BODY_LINGER_BYTES (8 MiB) as well as BODY_LINGER_MS

## 2.0.97 (2026-12-11)

server: the malformed correlation id is said once, by core's correlation line

## 2.0.96 (2026-12-11)

README promises name their tests (placeholder ids resolved)

## 2.0.95 (2026-12-11)

server: a plain request target is split without new URL (requestTarget.split, server-532)

## 2.0.94 (2026-12-11)

server: headersOf in one loop, the body limits of a route kept (server-532)

## 2.0.93 (2026-12-11)

server: signed links on SQL and document stores, route-only middleware, bounds

## 2.0.92 (2026-12-11)

server: the stall warning of an event stream names its source and a hint

## 2.0.91 (2026-12-11)

server: a body cut past the drain limit answers Connection: close

## 2.0.90 (2026-12-11)

base: only an @EventStream({ source: 'push' }) is read ahead; a pull source keeps its backpressure; the read-nothing warning names the queued bytes (server-572)

## 2.0.89 (2026-12-11)

base: cap the connections of one address still sending headers (server-564)

## 2.0.88 (2026-12-11)

base: read event streams ahead and cut a reader past the queued bytes (server-566)

## 2.0.87 (2026-12-10)

server: a node:http request without a body is not read (server-532); memory-form figures of 2.0.86

## 2.0.86 (2026-12-10)

server: README on cut event-stream readers, unpausable sources and the cost per reader (server-560)

## 2.0.85 (2026-12-10)

server: stream answers written by a drain-aware loop instead of Readable.from and pipeline (server-560)

## 2.0.84 (2026-12-10)

server: one capture of the call's context instead of nine binds per call (server-560, server-532)

## 2.0.83 (2026-12-10)

server: a file in memory keeps its chunks and moveTo writes them with writev (server-561)

## 2.0.82 (2026-12-10)

server: a binary body is the bytes read, shared with rawBody, no second copy

## 2.0.81 (2026-12-10)

server: the cut answer logs the correlation id of its written head; method and path as call attributes instead of a route field

## 2.0.80 (2026-12-10)

server: no eleventh close listener on stream answers, name the stall option that acted, slow-body 408 and cut answers in the call's context, warn of dropped connections, UploadContentMismatchError

## 2.0.79 (2026-12-10)

server: slow-client limits (timeout check, leyyo 408, maxConnections, whole-answer stall, SSE stall), stream logs in the call's context, bytes answers, loop-hold watch, upload content check, cut tus chunks kept, router insert

## 2.0.78 (2026-12-07)

Close the listener when a later start step fails; bound close while a listen is pending

- a serve failure after the listener opened closes it in the shutdown rollback (idempotent)
- close waits for a pending listen within its budget and closes a listen that lands late
- addUpgrade returns a disposer; core floor ^2.0.168

## 2.0.77 (2026-12-04)

server: README on services and the names of 5xx answers; Node 24

## 2.0.76 (2026-12-04)

server: check upload fields while reading, refuse undeclared files, listen in @OnServe

## 2.0.75 (2026-12-04)

Skip localizing every hidden error name, keep services from outside callers, document upload names

## 2.0.74 (2026-12-04)

Dots-only upload names take the field name; _OTHER beyond HTTP methods; log a replaced correlation id

## 2.0.73 (2026-12-03)

A closed route answers in a context of its own

## 2.0.72 (2026-12-03)

Name the app-wide security in the fix of an unsecured route

## 2.0.71 (2026-12-03)

httpPrefer moves to @leyyo/common-http; re-exported

## 2.0.70 (2026-12-03)

Mark a JSON body and the write of an input for the handler pipeline (common-1725, common-1726)

## 2.0.69 (2026-12-03)

server: a total route order (a fixed part wins whatever paths of other lengths sit between); route checks carry the warning and the error key

## 2.0.68 (2026-12-03)

server-fetch: stream answers as they come, run on workerd, Bun and Deno (server-73); base: shouldBufferStreams, no Node.js check off Node

## 2.0.67 (2026-12-03)

function providers wait for deferred work through backgroundWork.settleWithin

## 2.0.66 (2026-12-03)

aws: triggers of events that are not HTTP; startFunction on lifecycle.startOnce (server-464)
