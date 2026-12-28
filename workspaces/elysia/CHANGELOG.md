# Changelog

## 0.1.10 (2026-12-28)

leyyo build and leyyo extract in place of the build chain and leyyo gen (cli-1087)

## 0.1.9 (2026-12-28)

errorI18n of core names the translated error texts; I18n names in the hooks (i18n-150); leyyo extract in the hints (cli-1087)

## 0.1.8 (2026-12-28)

the leyyo files stand in src/leyyo/ and names are FQN.of (fil.2); the system files are the ones every repository shares (tol.3.1); every lint rule of leyyo is on

## 0.1.7 (2026-12-25)

server: limits, streams and shutdown of the platforms; links to records and sql

## 0.1.6 (2026-12-23)

tests: the entry test of each function provider carries its id in its own file

## 0.1.5 (2026-12-23)

the platform check runs for every server adapter; untrusted-proxy and unread-preset warnings; deploy files in the catalog (server-34)

## 0.1.4 (2026-12-23)

server: a provider hands the raw requests of a path on (addRawPath), for Socket.IO long polling; the GCP trace fallback is tested (websocket-3, server-28)

## 0.1.2 (2026-12-17)

Per-route body limits, HEAD and OPTIONS routes; streamed bodies on every provider (server-395)

## 0.1.1 (2026-12-17)

Optional internal port, isTls on requests, bodiless 204/304, vitestConditions

## 0.1.0 (2026-12-16)

Add @leyyo/server-elysia: an Elysia application serves the routes of @leyyo/server (server-3)

Add @leyyo/server-elysia/node: ElysiaNodeProvider listens on node:http, with Elysia's hooks before Leyyo's router (server-3)
