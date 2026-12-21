import type { FetchResult } from "../status/fetch"
import { resolveOptions } from "../status/options"
import { createPoller } from "../status/poller"
import type { StatusView } from "../status/types"
import { CACHE_STORE, REFRESH_STORE } from "./stores"

// The host provides its modules through `require`; the bundle must not carry them.
const plugin = require("@opencode/plugin")

declare const __out: { half?: unknown }

/** How often the app half looks for a refresh request that `Changed` did not deliver. */
const REFRESH_WATCH_MS = 2000

/**
 * The desktop's poller: one per app process, not per window and not per server.
 *
 * The status endpoint sends no CORS header, so the request goes through the host's native HTTP client
 * (`Http.FetchAsync`, the `network` capability), never a window. The view lands in the plugin's
 * in-memory store, which every window of this plugin reads; a window asks for a refresh by writing
 * the refresh store. It works the same whichever server a window is connected to, because no server
 * is involved.
 */
__out.half = plugin.defineApp((ctx: any) => {
  const { Http, Store, Console } = ctx.services
  const options = resolveOptions(ctx.options)
  const cache = Store.Memory(CACHE_STORE, null) as { Set(value: StatusView | null): void }
  const refresh = Store.Memory(REFRESH_STORE, 0) as {
    Get(): unknown
    Changed: { Connect(callback: () => void): { Disconnect?(): void } }
  }

  const fetch = async (): Promise<FetchResult> => {
    const res = await Http.FetchAsync({ url: options.apiUrl, timeout: 20, headers: { accept: "application/json" } })
    if (!res.ok) return { ok: false, error: res.error ?? (res.status ? `HTTP ${res.status}` : "request failed") }

    // The body is untrusted: the parser decides whether it is a status document.
    if (res.json !== undefined) return { ok: true, payload: res.json }
    try {
      return { ok: true, payload: JSON.parse(res.text) }
    } catch {
      return { ok: false, error: "the status feed did not answer with JSON" }
    }
  }

  const poller = createPoller({
    fetch,
    intervalSeconds: options.intervalSeconds,
    staleAfterSeconds: options.staleAfterSeconds,
    apiUrl: options.apiUrl,
    // Above the 20-second fetch timeout: only a request the host never settles is abandoned.
    abandonAfterSeconds: 30,
    onView: (view) => {
      if (view.error) Console.Warn("provider-status poll failed:", view.error)
      cache.Set(view)
    },
  })

  // A window asks for a poll by writing a new value to the refresh store. The host does not promise
  // that `Changed` fires in the app half for a window's write, so a short watch compares the value as
  // well. It reads memory and requests nothing; whichever path sees a new value first polls.
  let lastAsked = refresh.Get()
  const ask = (value: unknown = refresh.Get()) => {
    if (value === lastAsked) return
    lastAsked = value
    void poller.poll()
  }
  const asked = refresh.Changed.Connect((value?: unknown) => ask(value ?? refresh.Get()))
  const watch = setInterval(() => ask(), REFRESH_WATCH_MS)

  ctx.Disposing?.Connect(() => {
    asked?.Disconnect?.()
    clearInterval(watch)
    poller.stop()
  })
})
