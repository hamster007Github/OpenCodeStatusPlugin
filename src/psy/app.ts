import { createRecorder, parseDiagState } from "../status/diag"
import type { DiagData, DiagState } from "../status/diag"
import type { FetchResult } from "../status/fetch"
import { debugEnabled, resolveOptions } from "../status/options"
import { createPoller } from "../status/poller"
import type { PrefsValue, StatusView } from "../status/types"
import { CACHE_STORE, DIAG_STORE, REFRESH_STORE } from "./stores"

// The host provides its modules through `require`; the bundle must not carry them.
const plugin = require("@opencode/plugin")

declare const __out: { half?: unknown }
/** The package version, filled in by the build. */
declare const __PLUGIN_VERSION__: string

/** How often the app half looks for a refresh request that `Changed` did not deliver. */
const REFRESH_WATCH_MS = 2000
/** A watch run that comes later than this is a gap in the debug recording. */
const WATCH_GAP_MS = 10_000
/** How often the debug recording tells the windows that the app half's timer still runs. */
const HEARTBEAT_MS = 10_000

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
  const cache = Store.Memory(CACHE_STORE, null) as { Set(value: StatusView | null): void; Version?(): number }
  const refresh = Store.Memory(REFRESH_STORE, 0) as {
    Get(): unknown
    Changed: { Connect(callback: () => void): { Disconnect?(): void } }
  }

  const prefs = Store.Value("prefs", {}) as { Get(): PrefsValue | null; Changed?: { Connect(callback: () => void): unknown } }
  const diag = Store.Memory(DIAG_STORE, null) as { Get(): unknown; Set(value: DiagState | null): void }

  // The store survives a hot reload, so a recording shows what led to one.
  const recorder = createRecorder({ gapMs: WATCH_GAP_MS, initial: parseDiagState(diag.Get())?.events ?? [] })
  let beat = 0

  /** The recording observes the poller; a fault in it must never become a fault of the poller. */
  const share = () => {
    try {
      diag.Set(recorder.on() ? { beat: beat || null, events: recorder.entries() } : null)
    } catch (cause) {
      Console.Warn("provider-status debug recording failed:", cause instanceof Error ? cause.message : String(cause))
    }
  }
  const record = (event: string, data?: DiagData) => {
    if (!recorder.on()) return
    recorder.record(event, data)
    share()
  }
  /** Follows the switch on the settings page, which takes effect without a reload. */
  const syncDebug = () => {
    if (recorder.set(debugEnabled(options, prefs.Get() ?? {}))) share()
  }
  syncDebug()
  // A recording left by an earlier load is dropped when it is off now.
  if (!recorder.on() && diag.Get() !== null) share()
  record("setup", { version: __PLUGIN_VERSION__, contract: String(ctx.contract) })
  prefs.Changed?.Connect(syncDebug)

  const fetch = async (): Promise<FetchResult> => {
    const res = await Http.FetchAsync({ url: options.apiUrl, timeout: 20, headers: { accept: "application/json" } })
    const status: number = res.status
    if (!res.ok) return { ok: false, status, error: res.error ?? (status ? `HTTP ${status}` : "request failed") }

    // The body is untrusted: the parser decides whether it is a status document.
    if (res.json !== undefined) return { ok: true, status, payload: res.json }
    try {
      return { ok: true, status, payload: JSON.parse(res.text) }
    } catch {
      return { ok: false, status, error: "the status feed did not answer with JSON" }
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
      try {
        cache.Set(view)
      } catch (cause) {
        record("cache-set-failed", { error: cause instanceof Error ? cause.message : String(cause) })
        throw cause
      }
      record("cache-set", { version: cache.Version?.() })
    },
    onEvent: ({ type, ...data }) => record(`poll-${type}`, data),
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
  const watch = setInterval(() => {
    syncDebug()
    recorder.tick()
    if (recorder.on() && Date.now() - beat >= HEARTBEAT_MS) {
      beat = Date.now()
      share()
    }
    ask()
  }, REFRESH_WATCH_MS)

  ctx.Disposing?.Connect((reason?: unknown) => {
    record("dispose", { reason: String(reason) })
    asked?.Disconnect?.()
    clearInterval(watch)
    poller.stop()
  })
})
