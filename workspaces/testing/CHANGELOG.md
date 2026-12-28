# Changelog

## 2.0.37 (2026-12-28)

leyyo build and leyyo extract in place of the build chain and leyyo gen (cli-1087)

## 2.0.36 (2026-12-28)

errorI18n of core names the translated error texts; I18n names in the hooks (i18n-150); leyyo extract in the hints (cli-1087)

## 2.0.35 (2026-12-28)

the leyyo files stand in src/leyyo/ and names are FQN.of (fil.2); the system files are the ones every repository shares (tol.3.1); every lint rule of leyyo is on

## 2.0.34 (2026-12-26)

server: a second file in a field of one file is a 413 (server-t772); server-t113 on a list field (nvl-1052)

## 2.0.33 (2026-12-26)

server: an SSE answer writes its head at once, with an ': open' comment (nvl-1060)

## 2.0.32 (2026-12-25)

server: a forced close at the end of the drain no longer ends the outgoing calls of the running requests

## 2.0.31 (2026-12-25)

server: limits, streams and shutdown of the platforms; links to records and sql

## 2.0.30 (2026-12-24)

A close no longer waits for a connection that never sent a byte (server-722; server-t723)

## 2.0.29 (2026-12-24)

the server's own log lines carry the context it was told to listen in (server-t714, server-t715); server-t456 waits for the worker's handler

## 2.0.28 (2026-12-23)

the per-request cost cut (server-532), the 408 of slow headers answered in the application's context, the signed-link memory reason at first use (prd.12)

## 2.0.27 (2026-12-23)

tests: the entry test of each function provider carries its id in its own file

## 2.0.26 (2026-12-23)

the platform check runs for every server adapter; untrusted-proxy and unread-preset warnings; deploy files in the catalog (server-34)

## 2.0.25 (2026-12-23)

server: a provider hands the raw requests of a path on (addRawPath), for Socket.IO long polling; the GCP trace fallback is tested (websocket-3, server-28)

## 2.0.24 (2026-12-23)

server: a path parameter takes a pattern (:id(\d+)) and the last part may be a wildcard (*path), the same on every provider (server-41)

## 2.0.22 (2026-12-18)

Read the input type of the request's media type (@InputFor, common-1987)

## 2.0.21 (2026-12-17)

Raise the floor of server in server-testing

## 2.0.20 (2026-12-17)

Per-route body limits, HEAD and OPTIONS routes; streamed bodies on every provider (server-395)

## 2.0.19 (2026-12-16)

Precognition: a call that only checks its input, 204 or the validation errors (rule-8, server-t605)

## 2.0.18 (2026-12-16)

Compressed request bodies (gzip, deflate, br) are decompressed on every provider, within the body limit (server-338)

## 2.0.17 (2026-12-16)

Answers outside a route in a call context: preflight, unreadable path and body (server-410)

## 2.0.16 (2026-12-16)

@Upload({ maxCount }): UploadCountError (413) past a field's count (server-500)

## 2.0.15 (2026-12-14)

Mark the Node.js-only packages: the node-only keyword and the runtime line of the README (key.1.8)

## 2.0.14 (2026-12-11)

server-testing: the echo routes of the input suite take no input, so the pipeline's prototype-key check of core 2.0.209 never hides what a provider read

## 2.0.13 (2026-12-10)

server: a file in memory keeps its chunks and moveTo writes them with writev (server-561)

## 2.0.12 (2026-12-10)

server: the cut answer logs the correlation id of its written head; method and path as call attributes instead of a route field

## 2.0.11 (2026-12-10)

server: no eleventh close listener on stream answers, name the stall option that acted, slow-body 408 and cut answers in the call's context, warn of dropped connections, UploadContentMismatchError

## 2.0.10 (2026-12-10)

server: slow-client limits (timeout check, leyyo 408, maxConnections, whole-answer stall, SSE stall), stream logs in the call's context, bytes answers, loop-hold watch, upload content check, cut tus chunks kept, router insert

## 2.0.9 (2026-12-07)

Close the listener when a later start step fails; bound close while a listen is pending

- a serve failure after the listener opened closes it in the shutdown rollback (idempotent)
- close waits for a pending listen within its budget and closes a listen that lands late
- addUpgrade returns a disposer; core floor ^2.0.168

## 2.0.8 (2026-12-04)

server: check upload fields while reading, refuse undeclared files, listen in @OnServe

## 2.0.7 (2026-12-04)

Skip localizing every hidden error name, keep services from outside callers, document upload names

## 2.0.6 (2026-12-03)

server-fetch: stream answers as they come, run on workerd, Bun and Deno (server-73); base: shouldBufferStreams, no Node.js check off Node
