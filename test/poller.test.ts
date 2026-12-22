import { describe, expect, test } from "bun:test"
import type { FetchResult } from "../src/status/fetch"
import { createPoller } from "../src/status/poller"
import type { PollEvent } from "../src/status/poller"
import type { StatusView } from "../src/status/types"

const feed = {
  updatedAt: Date.now(),
  since: 0,
  stale: false,
  status: "operational",
  components: [{ service: "go", status: "operational", reason: "none", since: 0, models: [], breakdown: [], speed: {} }],
  incidents: [],
  notes: [],
  history: [],
}

/** A poller on a fake clock and a fake interval, with a fetch the test resolves by hand. */
function setup() {
  const pending: Array<(result: FetchResult) => void> = []
  const views: StatusView[] = []
  const events: PollEvent[] = []
  const ticks: Array<() => void> = []
  let cleared = 0
  const clock = { now: 1_000_000 }

  const poller = createPoller({
    now: () => clock.now,
    abandonAfterSeconds: 30,
    fetch: () => new Promise<FetchResult>((resolve) => pending.push(resolve)),
    intervalSeconds: 60,
    staleAfterSeconds: 180,
    apiUrl: "https://status.opencode.ai/api/status",
    onView: (view) => views.push(view),
    onEvent: (event) => events.push(event),
    setInterval: (callback) => ticks.push(callback),
    clearInterval: () => void cleared++,
  })

  return { poller, pending, views, events, ticks, clock, cleared: () => cleared }
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

describe("the poller", () => {
  test("polls at start, has no view before the first answer, and reports every attempt", async () => {
    const { poller, pending, views } = setup()

    expect(pending).toHaveLength(1)
    expect(poller.view()).toBeUndefined()

    pending[0]!({ ok: true, payload: feed })
    await settle()
    expect(views).toHaveLength(1)
    expect(poller.view()?.snapshot).not.toBeNull()
  })

  test("joins a poll already in flight instead of starting a second one", async () => {
    const { poller, pending, ticks } = setup()

    void poller.poll()
    ticks[0]!()
    expect(pending).toHaveLength(1)

    pending[0]!({ ok: true, payload: feed })
    await settle()
    void poller.poll()
    expect(pending).toHaveLength(2)
  })

  test("abandons a poll that never answers, reports it, and ignores its late answer", async () => {
    const { poller, pending, views, ticks, clock } = setup()

    clock.now += 10_000
    ticks[0]!()
    expect(pending).toHaveLength(1)

    clock.now += 25_000
    void poller.poll()
    expect(pending).toHaveLength(2)
    expect(views).toHaveLength(1)
    expect(views[0]?.error).toBe("the status request did not answer")
    expect(views[0]?.snapshot).toBeNull()

    pending[1]!({ ok: true, payload: feed })
    await settle()
    expect(views).toHaveLength(2)
    expect(views[1]?.error).toBeNull()
    expect(views[1]?.snapshot).not.toBeNull()

    pending[0]!({ ok: false, error: "late" })
    await settle()
    expect(views).toHaveLength(2)
    expect(poller.view()?.error).toBeNull()

    void poller.poll()
    expect(pending).toHaveLength(3)
  })

  test("reports what each attempt did", async () => {
    const { pending, events, ticks, clock } = setup()

    ticks[0]!()
    clock.now += 35_000
    ticks[0]!()
    pending[1]!({ ok: false, status: 503, error: "HTTP 503" })
    await settle()
    pending[0]!({ ok: true, payload: feed })
    await settle()

    expect(events.map((event) => [event.type, event.poll])).toEqual([
      ["start", 1],
      ["join", 1],
      ["abandon", 1],
      ["start", 2],
      ["end", 2],
      ["late", 1],
    ])
    expect(events[4]).toMatchObject({ ok: false, status: 503, error: "HTTP 503" })
  })

  test("a fetch that throws is a failed attempt, not a crash", async () => {
    const views: StatusView[] = []
    createPoller({
      fetch: async () => {
        throw new Error("socket hang up")
      },
      intervalSeconds: 60,
      staleAfterSeconds: 180,
      apiUrl: "x",
      onView: (view) => views.push(view),
      setInterval: () => 0,
      clearInterval: () => undefined,
    })
    await settle()

    expect(views[0]?.snapshot).toBeNull()
    expect(views[0]?.error).toBe("socket hang up")
  })

  test("stop clears the interval and drops an answer that arrives afterwards", async () => {
    const { poller, pending, views, cleared } = setup()

    poller.stop()
    expect(cleared()).toBe(1)

    pending[0]!({ ok: true, payload: feed })
    await settle()
    expect(views).toHaveLength(0)
  })
})
