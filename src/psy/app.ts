import { parsePayload } from "../status/parse"
import { resolveOptions } from "../status/options"

// The host provides its modules through `require`; the bundle must not carry them.
declare const require: (id: string) => any
const plugin = require("@opencode/plugin")

/**
 * SPIKE (0.3.0): the app half polls the status feed itself, with the host's native HTTP client, and
 * shares what it saw with every window through the plugin's in-memory store. It answers three
 * questions in the app: does the fetch work without CORS, does the app half run (once) whichever
 * config loads the plugin, and does the desktop load the package without a server part.
 */
declare const __out: { half?: unknown }

/** One app-half copy's last poll. Every copy keeps its own entry, so live copies can be counted. */
export interface SpikeCopy {
  at: number
  started: number
  ok: boolean
  status: number
  error: string | null
  services: number
  polls: number
}

/** A heartbeat between polls, so a live copy is told apart from one that went away. */
const BEAT_MS = 10_000

__out.half = plugin.defineApp((ctx: any) => {
  const { Http, Store, Console } = ctx.services
  const options = resolveOptions(ctx.options)
  const me = Math.random().toString(36).slice(2, 8)
  const started = Date.now()
  const shared = Store.Memory("spike-copies", {}) as {
    Get(): Record<string, SpikeCopy>
    Set(value: Record<string, SpikeCopy>): void
  }

  let last: SpikeCopy = { at: started, started, ok: false, status: 0, error: "not polled yet", services: 0, polls: 0 }
  const publish = () => {
    last = { ...last, at: Date.now() }
    shared.Set({ ...shared.Get(), [me]: last })
  }
  Console.Log(`provider-status app half ${me} set up, contract ${ctx.contract}`)
  publish()

  const poll = async () => {
    const polls = last.polls + 1
    try {
      const res = await Http.FetchAsync({ url: options.apiUrl, timeout: 20, headers: { accept: "application/json" } })
      const parsed = res.ok ? parsePayload(res.json ?? JSON.parse(res.text)) : null
      last = {
        ...last,
        polls,
        ok: parsed !== null,
        status: res.status,
        error: res.ok ? (parsed ? null : "not a status document") : (res.error ?? `HTTP ${res.status}`),
        services: parsed?.services.length ?? 0,
      }
    } catch (cause) {
      last = { ...last, polls, ok: false, status: 0, error: cause instanceof Error ? cause.message : String(cause), services: 0 }
    }
    Console.Log(`provider-status app half ${me} poll ${polls}: ok=${last.ok} status=${last.status} error=${last.error ?? "-"}`)
    publish()
  }

  void poll()
  const pollTimer = setInterval(() => void poll(), options.intervalSeconds * 1000)
  const beatTimer = setInterval(publish, BEAT_MS)
  ctx.Disposing?.Connect(() => {
    clearInterval(pollTimer)
    clearInterval(beatTimer)
    const rest = { ...shared.Get() }
    delete rest[me]
    shared.Set(rest)
  })
})
