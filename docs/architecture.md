# Architecture

How the plugin gets the status from the feed to the screen. The feed itself (fields, enumerations,
units, staleness) is described in [`status-feed.md`](status-feed.md); what the user sees and every
option are in the [README](../README.md).

## Overview

There is no server part. The status is the same for everyone, so the desktop and the CLI each poll
the public feed themselves, and no OpenCode server is involved. Why, and what it replaced:
[ADR 0001](adr/0001-poll-in-desktop-and-cli.md).

```mermaid
flowchart TD
  feed[("status.opencode.ai/api/status")]

  subgraph desktop["OpenCode Desktop (one process)"]
    app["App half<br/>one per plugin copy<br/>poll, validate, keep last good"]
    cache[("Store.Memory 'cache'<br/>the view")]
    refresh[("Store.Memory 'refresh'<br/>poll-now requests")]
    win["Every window<br/>pill, panel, settings page, command"]
  end

  subgraph cli["opencode CLI (one per process)"]
    tui["TUI part<br/>poll, validate, keep last good"]
    tuiui["Footer mark,<br/>/provider-status"]
  end

  feed -- "Http.FetchAsync (network capability)" --> app
  app -- "writes" --> cache
  cache -- "Changed, read" --> win
  win -- "writes on Refresh" --> refresh
  refresh -- "Changed or 2 s watch" --> app

  feed -- "fetch" --> tui
  tui --> tuiui
```

- **The app half** (`src/psy/app.ts`) runs once per desktop process, before any window. It fetches
  the feed with the host's HTTP client, because the endpoint sends no CORS header, and writes the
  view to the plugin's in-memory store `cache`.
- **A window** (`src/psy/init.ts`) only reads `cache`, and redraws when it changes. It never fetches
  the endpoint and never calls a server.
- **The TUI part** (`src/tui.tsx`, `src/tui/data.ts`) runs the same poller in the CLI process with
  the runtime's `fetch`, and reads the plugin options instead of the desktop's settings store.

## Refresh

A window cannot fetch, so "Check now" asks the app half through a store.

```mermaid
sequenceDiagram
  participant W as Window
  participant R as Store 'refresh'
  participant A as App half
  participant F as Status feed
  participant C as Store 'cache'

  W->>W: busy = true (spinner)
  W->>R: Set(timestamp)
  alt Changed reaches the app half
    R-->>A: Changed
  else it does not
    A->>R: Get() on the 2-second watch, value is new
  end
  A->>F: poll (joins one already in flight)
  F-->>A: payload or error
  A->>C: Set(view)
  C-->>W: Changed, new checkedAt
  W->>W: busy = false
```

The host does not promise that `Changed` fires in the app half for a window's write, so the app half
also compares the value every 2 seconds. That reads memory and requests nothing, and each new value
polls once, whichever path sees it first. A window that hears nothing within 25 seconds stops showing
the spinner.

## Local and remote copies

The desktop reads plugins from `opencode.json(c)` on each server it connects to. A copy configured on
the app's own server is a local plugin; one configured only on a WSL or remote server reaches the
desktop as a remote plugin.

```mermaid
flowchart LR
  subgraph desktop["OpenCode Desktop"]
    subgraph local["Local copy (Windows config)"]
      la["App half"] --> lc[("cache")]
    end
    subgraph remote["Remote copy (WSL config)"]
      ra["App half"] --> rc[("cache")]
    end
    hw["Host session window"]
    ww["WSL session window"]
  end
  feed[("status feed")]

  feed --> la
  feed --> ra
  lc --> hw
  rc --> ww
```

- Each copy has its own app half and its own store, and a window reads the copy it was loaded with.
  The status works whichever config carries the plugin; with both configured, the desktop polls once
  per copy.
- The remote copy's request still goes from the desktop straight to the feed, not through the WSL or
  remote server. Whether the desktop keeps a remote copy running while its server is unreachable is
  up to the host and not yet verified.

## The poller

`src/status/poller.ts` is shared by the app half and the TUI part.

- **A plain interval.** It polls at start and on every tick of a `setInterval`, so a machine that
  was suspended polls again on its first tick after waking.
- **One poll at a time.** A refresh or a tick joins a poll already in flight instead of starting a
  second one.
- **A poll that never answers is abandoned.** After `abandonAfterSeconds` (30 in the desktop, above
  its 20-second fetch timeout; 60 by default) the next tick or refresh records "the status request
  did not answer" and starts a new poll, and the late answer of the old one is ignored. A promise the
  host lost, for example while a remote server reconnected, cannot silence the poller.
- **Last good snapshot.** A failed attempt keeps the previous snapshot and records the error, so the
  selectors call it stale. An error never turns into health.

## Facts the code keeps

- **The poller keeps a bounded snapshot, the surface applies the scope.** The settings page changes
  the watched scope without a reload, so the poller cannot be the only place that knows it. The view
  keeps every service in the feed, the ongoing incidents and 56 history buckets; the window and the
  CLI narrow that to their scope through the same selector.
- **The payload is untrusted.** Unknown states, unknown reasons, missing fields and non-numeric
  speeds degrade to `unknown` or to no value. A response that does not look like a status document
  keeps the previous snapshot and marks the view stale. The `cache` store is parsed by the window
  too.
- **The window has one timer.** Every 5 seconds it redraws the check age, ends a refresh that was
  never answered, and says so when no view arrived within 30 seconds. It makes no request.
- **The origin's model list is `breakdown[]`.** `models[]` exists but is empty; both are read so a
  change upstream does not blank the panel.

## Source map

| Path | What it is |
| --- | --- |
| `gui/plugin.toml` | The desktop half's Psychoscript manifest; `./gui-experimental` points at its built copy in `dist/gui/`. |
| `src/psy/app.ts` | The app half: the desktop's poller and the `cache` and `refresh` stores. |
| `src/psy/init.ts`, `panel.ts`, `settings.ts`, `notify.ts` | The window half: setup, pill and command; side panel; settings page; notifications. |
| `src/psy/stores.ts` | The store names both halves share. |
| `src/tui.tsx` | The `./tui` entry. |
| `src/tui/` | CLI controller (its poller), footer mark, detail dialogs, notifications and copy. |
| `src/status/` | The status domain: types, fetch, the shared poller, parsing, watched-scope selectors, formatting and the shared severity mark. |
| `src/copy.ts` | Translator-based labels shared by the window and the CLI. |
| `src/i18n.ts` | The English and German dictionaries; the build writes them to `dist/gui/locales/`, and the CLI reads them directly. |
| `scripts/build-gui.ts` | Builds `init.js` and `app.js`, one plain bundle each; the modules the app provides stay `require` calls. |
| `scripts/api-contract.ts` | The live API contract check; not shipped. |
