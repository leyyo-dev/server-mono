# Changelog

## 2.0.49 (2026-12-28)

leyyo build and leyyo extract in place of the build chain and leyyo gen (cli-1087)

## 2.0.48 (2026-12-28)

errorI18n of core names the translated error texts; I18n names in the hooks (i18n-150); leyyo extract in the hints (cli-1087)

## 2.0.47 (2026-12-28)

the leyyo files stand in src/leyyo/ and names are FQN.of (fil.2); the system files are the ones every repository shares (tol.3.1); every lint rule of leyyo is on

## 2.0.46 (2026-12-26)

server: socketTimeoutMs of .http(...), a connection silent past it is closed (nvl-1059, server-t773, server-t774)

## 2.0.45 (2026-12-25)

server: a forced close at the end of the drain no longer ends the outgoing calls of the running requests

## 2.0.44 (2026-12-25)

server: limits, streams and shutdown of the platforms; links to records and sql

## 2.0.43 (2026-12-24)

server: a JSON body past the key limit of its route is refused before it is parsed (nvl-1018; server-t718 to t721)

## 2.0.42 (2026-12-24)

server: a request body a handler leaves half read is drained, so its connection is free again

## 2.0.41 (2026-12-23)

the per-request cost cut (server-532), the 408 of slow headers answered in the application's context, the signed-link memory reason at first use (prd.12)

## 2.0.40 (2026-12-23)

the platform check runs for every server adapter; untrusted-proxy and unread-preset warnings; deploy files in the catalog (server-34)

## 2.0.39 (2026-12-23)

server: a provider hands the raw requests of a path on (addRawPath), for Socket.IO long polling; the GCP trace fallback is tested (websocket-3, server-28)

## 2.0.38 (2026-12-18)

Listen in the module's async context, so a request inherits no bootstrap stores (common-1892)

## 2.0.37 (2026-12-17)

Per-route body limits, HEAD and OPTIONS routes; streamed bodies on every provider (server-395)

## 2.0.36 (2026-12-17)

@leyyo/platform: the platform catalog, presets and the start warning (server-34)

## 2.0.35 (2026-12-17)

Optional internal port, isTls on requests, bodiless 204/304, vitestConditions

## 2.0.34 (2026-12-16)

Providers for Koa, Hono, Elysia and Cloudflare Workers; Hono and Elysia listen on Node.js too (server-1, server-2, server-3, server-7)

## 2.0.33 (2026-12-16)

server-node, -express, -fastify take @leyyo/server ^2.0.119 (replyInCall)

## 2.0.32 (2026-12-16)

Answers outside a route in a call context: preflight, unreadable path and body (server-410)

## 2.0.31 (2026-12-16)

Tests that ignore their input use @NoInput() (server-331)

## 2.0.30 (2026-12-14)

Mark the Node.js-only packages: the node-only keyword and the runtime line of the README (key.1.8)

## 2.0.29 (2026-12-14)

Share the listeners of node:http answers; arm the stall timer only with bytes buffered (common-1892)

## 2.0.28 (2026-12-13)

Add @StreamBody: a raw body read as it arrives (HttpRequest.bodyStream)

## 2.0.27 (2026-12-11)

server: a plain request target is split without new URL (requestTarget.split, server-532)

## 2.0.26 (2026-12-11)

base: cap the connections of one address still sending headers (server-564)

## 2.0.25 (2026-12-10)

server: no eleventh close listener on stream answers, name the stall option that acted, slow-body 408 and cut answers in the call's context, warn of dropped connections, UploadContentMismatchError

## 2.0.24 (2026-12-10)

server: slow-client limits (timeout check, leyyo 408, maxConnections, whole-answer stall, SSE stall), stream logs in the call's context, bytes answers, loop-hold watch, upload content check, cut tus chunks kept, router insert

## 2.0.23 (2026-12-07)

Close the listener when a later start step fails; bound close while a listen is pending

- a serve failure after the listener opened closes it in the shutdown rollback (idempotent)
- close waits for a pending listen within its budget and closes a listen that lands late
- addUpgrade returns a disposer; core floor ^2.0.168

## 2.0.22 (2026-12-03)

raise the @leyyo/server floors to 2.0.66
