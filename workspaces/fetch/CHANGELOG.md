# Changelog

## 0.1.14 (2026-12-28)

leyyo build and leyyo extract in place of the build chain and leyyo gen (cli-1087)

## 0.1.13 (2026-12-28)

errorI18n of core names the translated error texts; I18n names in the hooks (i18n-150); leyyo extract in the hints (cli-1087)

## 0.1.12 (2026-12-28)

the leyyo files stand in src/leyyo/ and names are FQN.of (fil.2); the system files are the ones every repository shares (tol.3.1); every lint rule of leyyo is on

## 0.1.11 (2026-12-25)

server: a forced close at the end of the drain no longer ends the outgoing calls of the running requests

## 0.1.10 (2026-12-25)

server: limits, streams and shutdown of the platforms; links to records and sql

## 0.1.9 (2026-12-23)

tests: the entry test of each function provider carries its id in its own file

## 0.1.8 (2026-12-23)

the platform check runs for every server adapter; untrusted-proxy and unread-preset warnings; deploy files in the catalog (server-34)

## 0.1.6 (2026-12-17)

Per-route body limits, HEAD and OPTIONS routes; streamed bodies on every provider (server-395)

## 0.1.5 (2026-12-17)

Optional internal port, isTls on requests, bodiless 204/304, vitestConditions

## 0.1.4 (2026-12-16)

Providers for Koa, Hono, Elysia and Cloudflare Workers; Hono and Elysia listen on Node.js too (server-1, server-2, server-3, server-7)

## 0.1.3 (2026-12-07)

Close the listener when a later start step fails; bound close while a listen is pending

- a serve failure after the listener opened closes it in the shutdown rollback (idempotent)
- close waits for a pending listen within its budget and closes a listen that lands late
- addUpgrade returns a disposer; core floor ^2.0.168

## 0.1.2 (2026-12-04)

server: check upload fields while reading, refuse undeclared files, listen in @OnServe

## 0.1.1 (2026-12-03)

server-fetch: stream answers as they come, run on workerd, Bun and Deno (server-73); base: shouldBufferStreams, no Node.js check off Node

## 0.1.0 (2026-12-03)

fetch: @leyyo/server-fetch, a standard Request to a Response (server-35)
