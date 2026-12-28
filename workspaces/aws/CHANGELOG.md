# Changelog

## 2.0.42 (2026-12-28)

leyyo build and leyyo extract in place of the build chain and leyyo gen (cli-1087)

## 2.0.41 (2026-12-28)

errorI18n of core names the translated error texts; I18n names in the hooks (i18n-150); leyyo extract in the hints (cli-1087)

## 2.0.40 (2026-12-28)

the leyyo files stand in src/leyyo/ and names are FQN.of (fil.2); the system files are the ones every repository shares (tol.3.1); every lint rule of leyyo is on

## 2.0.39 (2026-12-25)

server: a forced close at the end of the drain no longer ends the outgoing calls of the running requests

## 2.0.38 (2026-12-25)

server: limits, streams and shutdown of the platforms; links to records and sql

## 2.0.37 (2026-12-23)

tests: the entry test of each function provider carries its id in its own file

## 2.0.36 (2026-12-23)

the platform check runs for every server adapter; untrusted-proxy and unread-preset warnings; deploy files in the catalog (server-34)

## 2.0.35 (2026-12-23)

tests: suites against real servers record their run with vitestKit.useRealRun (site-33)

## 2.0.33 (2026-12-17)

Per-route body limits, HEAD and OPTIONS routes; streamed bodies on every provider (server-395)

## 2.0.32 (2026-12-17)

Optional internal port, isTls on requests, bodiless 204/304, vitestConditions

## 2.0.31 (2026-12-07)

Close the listener when a later start step fails; bound close while a listen is pending

- a serve failure after the listener opened closes it in the shutdown rollback (idempotent)
- close waits for a pending listen within its budget and closes a listen that lands late
- addUpgrade returns a disposer; core floor ^2.0.168

## 2.0.30 (2026-12-04)

server: check upload fields while reading, refuse undeclared files, listen in @OnServe

## 2.0.29 (2026-12-03)

function providers wait for deferred work through backgroundWork.settleWithin

## 2.0.28 (2026-12-03)

raise the @leyyo/server floors to 2.0.66

## 2.0.27 (2026-12-03)

aws: triggers of events that are not HTTP; startFunction on lifecycle.startOnce (server-464)
