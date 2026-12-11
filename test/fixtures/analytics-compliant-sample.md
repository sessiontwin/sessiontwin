2026-09-30 — DRAFT, metric catalog

## METRICS — DEFINITIONS

METRIC: suite health — whether the declared test command exits cleanly on a clean checkout.

## SOURCES — WHERE EACH NUMBER COMES FROM

SOURCE: `package.json` declares the command the metric is read from.

## BLIND SPOTS — WHAT THE DATA CANNOT ANSWER

Why a test fails is NOT_MEASURED by this metric; it records only that it did.

## UNVERIFIED

This metric catalog is UNVERIFIED: no independent check grades whether it is right.

The predicate that refuses this document lives at `test/a-metric-with-no-source-is-a-rumour.test.js`.
