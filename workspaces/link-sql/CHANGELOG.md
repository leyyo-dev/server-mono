# Changelog

## 0.1.23 (2027-01-01)

server: inject of the memory server streams the body of a @StreamBody route and reads a body by its type (server-t787 to server-t789); the marks of signed links are in leyyo_signed_link_uses

## 0.1.22 (2026-12-28)

leyyo build and leyyo extract in place of the build chain and leyyo gen (cli-1087)

## 0.1.21 (2026-12-28)

errorI18n of core names the translated error texts; I18n names in the hooks (i18n-150); leyyo extract in the hints (cli-1087)

## 0.1.20 (2026-12-28)

the leyyo files stand in src/leyyo/ and names are FQN.of (fil.2); the system files are the ones every repository shares (tol.3.1); every lint rule of leyyo is on

## 0.1.19 (2026-12-23)

tests: real-run records in the remaining suites, a describe per server, targets that name the sandbox (site-33)

## 0.1.18 (2026-12-23)

tests: suites against real servers record their run with vitestKit.useRealRun (site-33)

## 0.1.17 (2026-12-11)

server: signed links on SQL and document stores, route-only middleware, bounds

## 0.1.16 (2026-12-07)

Close the listener when a later start step fails; bound close while a listen is pending

- a serve failure after the listener opened closes it in the shutdown rollback (idempotent)
- close waits for a pending listen within its budget and closes a listen that lands late
- addUpgrade returns a disposer; core floor ^2.0.168

## 0.1.15 (2026-12-03)

raise the @leyyo/server floors to 2.0.66
