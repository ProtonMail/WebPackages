# 0003: One IndexedDB connection per SessionDb call

Accepted, 2026-11-27. Mattias picked option A. Commit bedea2b.

## Context

Every `SessionDb` method opened a connection and never closed it. A newer app version that bumps the schema would wait (`blocked`) until the browser collected every old connection, in every tab.

## Options

- A: open, run, close in `finally`, per call.
- B: one shared connection, closed on `blocking`, dropped on `terminated` or a failed open.

## Decision

A. No state to manage, and a schema upgrade only waits for calls already running. Opening per call costs a few milliseconds, which doesn't matter at sign-in. B only if that shows up in a profile.

## Consequences

Tabs still on 5.0.0 keep blocking an upgrade until their connections are collected, so this has to ship well before any schema version 2. After an upgrade, an old tab's next call fails with a `VersionError`.
