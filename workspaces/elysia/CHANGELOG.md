# Changelog

## 0.1.4 (2026-12-23)

server: a provider hands the raw requests of a path on (addRawPath), for Socket.IO long polling; the GCP trace fallback is tested (websocket-3, server-28)

## 0.1.2 (2026-12-17)

Per-route body limits, HEAD and OPTIONS routes; streamed bodies on every provider (server-395)

## 0.1.1 (2026-12-17)

Optional internal port, isTls on requests, bodiless 204/304, vitestConditions

## 0.1.0 (2026-12-16)

Add @leyyo/server-elysia: an Elysia application serves the routes of @leyyo/server (server-3)

Add @leyyo/server-elysia/node: ElysiaNodeProvider listens on node:http, with Elysia's hooks before Leyyo's router (server-3)
