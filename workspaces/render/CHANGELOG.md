# Changelog

## 2.0.26 (2026-12-28)

name leyyo list route by its singular word

## 2.0.25 (2026-12-28)

leyyo build and leyyo extract in place of the build chain and leyyo gen (cli-1087)

## 2.0.24 (2026-12-28)

errorI18n of core names the translated error texts; I18n names in the hooks (i18n-150); leyyo extract in the hints (cli-1087)

## 2.0.23 (2026-12-28)

the leyyo files stand in src/leyyo/ and names are FQN.of (fil.2); the system files are the ones every repository shares (tol.3.1); every lint rule of leyyo is on

## 2.0.21 (2026-12-07)

Close the listener when a later start step fails; bound close while a listen is pending

- a serve failure after the listener opened closes it in the shutdown rollback (idempotent)
- close waits for a pending listen within its budget and closes a listen that lands late
- addUpgrade returns a disposer; core floor ^2.0.168
