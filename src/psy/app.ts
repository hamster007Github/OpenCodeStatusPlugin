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

export interface SpikeValue {
  /** A random id per app half, so two copies show up as two ids. */
  copies: string[]
  at: number
  ok: boolean
  status: number
  error: string | null
  services: number
  polls: number
}

__out.half = plugin.defineApp((ctx: any) => {
  const { Http, Store, Console } = ctx.services
  const options = resolveOptions(ctx.options)
  const me = Math.random().toString(36).slice(2, 8)
  const shared = Store.Memory("spike", null) as { Get(): SpikeValue | null; Set(value: SpikeValue): void }

  const before = shared.Get()
  const copies = [...(before?.copies ?? []).filter((id) => id !== me), me]
  let polls = 0
  Console.Log(`provider-status app half ${me} set up, contract ${ctx.contract}, earlier copies: ${before?.copies?.join(",") ?? "none"}`)

  const poll = async () => {
    polls++
    let value: SpikeValue
    try {
      const res = await Http.FetchAsync({ url: options.apiUrl, timeout: 20, headers: { accept: "application/json" } })
      const parsed = res.ok ? parsePayload(res.json ?? JSON.parse(res.text)) : null
      value = {
        copies,
        at: Date.now(),
        ok: parsed !== null,
        status: res.status,
        error: res.ok ? (parsed ? null : "not a status document") : (res.error ?? `HTTP ${res.status}`),
        services: parsed?.services.length ?? 0,
        polls,
      }
    } catch (cause) {
      value = { copies, at: Date.now(), ok: false, status: 0, error: cause instanceof Error ? cause.message : String(cause), services: 0, polls }
    }
    Console.Log(`provider-status app half ${me} poll ${polls}: ok=${value.ok} status=${value.status} error=${value.error ?? "-"}`)
    shared.Set(value)
  }

  void poll()
  const timer = setInterval(() => void poll(), options.intervalSeconds * 1000)
  ctx.Disposing?.Connect(() => clearInterval(timer))
})
