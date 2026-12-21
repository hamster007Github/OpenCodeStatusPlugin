import type { Plugin } from "@opencode/plugin/tui"
import { createSignal } from "solid-js"
import { fetchStatus, type FetchResult } from "../status/fetch"
import { resolveOptions } from "../status/options"
import { createPoller } from "../status/poller"
import { isStale, scopeStatus } from "../status/select"
import type { ResolvedOptions, ScopedStatus, StatusView } from "../status/types"
import { maybeNotify } from "./notify"

export interface TuiStatusController {
  view: () => StatusView | undefined
  scoped: () => ScopedStatus | undefined
  stale: () => boolean
  busy: () => boolean
  options: ResolvedOptions
  /** Polls the feed now; joins a poll already in flight. */
  refresh: () => Promise<void>
  dispose: () => void
}

/**
 * The CLI's own poller. The TUI runs in the CLI process, where the endpoint's missing CORS header does
 * not matter, so it fetches the feed itself on the configured interval. No server is involved, so the
 * footer shows the same status whichever server the CLI is attached to.
 */
export function createStatus(
  context: Plugin.Context,
  fetch: (url: string) => Promise<FetchResult> = (url) => fetchStatus({ url }),
): TuiStatusController {
  const options = resolveOptions(context.options)
  const [view, setView] = createSignal<StatusView | undefined>(undefined)
  const [busy, setBusy] = createSignal(false)

  const poller = createPoller({
    fetch: () => fetch(options.apiUrl),
    intervalSeconds: options.intervalSeconds,
    staleAfterSeconds: options.staleAfterSeconds,
    apiUrl: options.apiUrl,
    onView: (next) => {
      setView(next)
      maybeNotify(context, next, options)
    },
  })

  const scoped = () => {
    const current = view()
    if (!current?.snapshot) return undefined
    return scopeStatus(current.snapshot, { services: options.services, models: options.models })
  }

  const stale = () => {
    const current = view()
    return current ? isStale(current, Date.now()) : true
  }

  return {
    view,
    scoped,
    stale,
    busy,
    options,
    refresh: async () => {
      setBusy(true)
      try {
        await poller.poll()
      } finally {
        setBusy(false)
      }
    },
    dispose: () => poller.stop(),
  }
}
