import type { FetchResult } from "./fetch"
import { parsePayload } from "./parse"
import type { StatusSnapshot, StatusView } from "./types"

/**
 * One poller per process: the desktop app's app half, or one CLI.
 *
 * It fetches the feed on a fixed interval, keeps the last good snapshot with its fetch time, and
 * reports a view after every attempt. A failed attempt keeps the last good snapshot and records the
 * error, so the selectors can call it stale; it never turns into health.
 *
 * The interval is a plain `setInterval`, not a chain of timeouts, so a suspended host cannot leave it
 * quiet: the next tick after a wake-up polls again.
 */
export interface PollerInput {
  /** Fetches the feed. The desktop passes the host's HTTP client, the CLI the runtime's `fetch`. */
  fetch: () => Promise<FetchResult>
  intervalSeconds: number
  staleAfterSeconds: number
  apiUrl: string
  /**
   * How long a poll may run before the next one stops joining it and starts afresh. A request whose
   * promise never settles (a host that dropped it, for one) must not silence the poller for good.
   * Defaults to 60; set it above the fetch's own timeout.
   */
  abandonAfterSeconds?: number
  /** Called with the new view after every attempt. */
  onView: (view: StatusView) => void
  now?: () => number
  setInterval?: (callback: () => void, ms: number) => unknown
  clearInterval?: (id: unknown) => void
}

export interface Poller {
  /** The current view; `undefined` until the first attempt finished. */
  view(): StatusView | undefined
  /** Polls now. A poll already in flight is joined instead of starting a second one. */
  poll(): Promise<void>
  stop(): void
}

export function createPoller(input: PollerInput): Poller {
  const now = input.now ?? Date.now
  const every = input.setInterval ?? ((callback, ms) => setInterval(callback, ms))
  const cancel = input.clearInterval ?? ((id) => clearInterval(id as ReturnType<typeof setInterval>))

  let snapshot: StatusSnapshot | null = null
  let fetchedAt: number | null = null
  let checkedAt: number | null = null
  let error: string | null = null
  let attempted = false
  let inflight: Promise<void> | null = null
  let stopped = false

  const view = (): StatusView | undefined =>
    attempted
      ? {
          fetchedAt,
          checkedAt,
          staleAfterSeconds: input.staleAfterSeconds,
          intervalSeconds: input.intervalSeconds,
          apiUrl: input.apiUrl,
          snapshot,
          error,
        }
      : undefined

  const abandonAfterMs = Math.max(1, input.abandonAfterSeconds ?? 60) * 1000
  let startedAt = 0
  // Each poll carries its generation; an abandoned poll that answers late is ignored.
  let generation = 0

  const poll = (): Promise<void> => {
    if (stopped) return Promise.resolve()
    if (inflight) {
      if (now() - startedAt < abandonAfterMs) return inflight
      // The poll never answered: record that, so the view does not sit on an old check age.
      inflight = null
      error = "the status request did not answer"
      attempted = true
      input.onView(view()!)
    }

    const mine = ++generation
    startedAt = now()
    checkedAt = startedAt
    const current = (async () => {
      let result: FetchResult
      try {
        result = await input.fetch()
      } catch (cause) {
        result = { ok: false, error: cause instanceof Error && cause.message ? cause.message : "request failed" }
      }
      if (stopped || mine !== generation) return

      const parsed = result.ok ? parsePayload(result.payload) : null
      if (parsed) {
        snapshot = parsed
        fetchedAt = now()
        error = null
      } else {
        error = result.ok ? "the status feed did not look like a status document" : result.error
      }
      attempted = true
      input.onView(view()!)
    })().finally(() => {
      if (inflight === current) inflight = null
    })

    inflight = current
    return current
  }

  const timer = every(() => void poll(), Math.max(1, input.intervalSeconds) * 1000)
  void poll()

  return {
    view,
    poll,
    stop: () => {
      stopped = true
      cancel(timer)
    },
  }
}
