import { describe, expect, test } from "bun:test"
import { isStale, scopeStatus, worstState } from "../src/status/select"
import type { StatusSnapshot, StatusView } from "../src/status/types"

const snapshot: StatusSnapshot = {
  updatedAt: 1_700_000_000_000,
  since: 1_699_000_000_000,
  stale: false,
  state: "degraded",
  services: [
    {
      service: "go",
      state: "degraded",
      reason: "latency",
      since: 1_700_000_000_000,
      speed: { ttft: 2000, tps: 100 },
      models: [
        { id: "model-a", state: "operational", reason: "none", speed: null },
        { id: "model-b", state: "degraded", reason: "latency", speed: null },
      ],
    },
    {
      service: "free",
      state: "operational",
      reason: "none",
      since: null,
      speed: null,
      models: [{ id: "free-a", state: "operational", reason: "none", speed: null }],
    },
  ],
  incidents: [
    {
      id: "i1",
      service: "go",
      startedAt: 1,
      state: "degraded",
      reason: "latency",
      models: ["model-b"],
      note: null,
    },
    {
      id: "i2",
      service: "free",
      startedAt: 2,
      state: "outage",
      reason: "errors",
      models: [],
      note: null,
    },
  ],
  history: [
    { start: 1, services: { go: "operational", free: "outage" }, models: { go: { "model-a": "operational" } } },
    { start: 2, services: { go: "degraded" }, models: { go: { "model-a": "degraded" } } },
  ],
}

const view = (patch: Partial<StatusView> = {}): StatusView => ({
  fetchedAt: 1_700_000_000_000,
  checkedAt: 1_700_000_000_000,
  staleAfterSeconds: 180,
  intervalSeconds: 60,
  apiUrl: "https://status.opencode.ai/api/status",
  snapshot,
  error: null,
  ...patch,
})

describe("worstState", () => {
  test("ranks an outage above a degradation above the unknown", () => {
    expect(worstState(["operational", "degraded", "outage"])).toBe("outage")
    expect(worstState(["operational", "degraded"])).toBe("degraded")
    expect(worstState(["operational", "unknown"])).toBe("unknown")
    expect(worstState(["operational"])).toBe("operational")
  })

  test("an empty scope is unknown, never operational", () => {
    expect(worstState([])).toBe("unknown")
  })
})

describe("scopeStatus", () => {
  test("keeps only the watched services and their incidents", () => {
    const scoped = scopeStatus(snapshot, { services: ["go"], models: "all" })

    expect(scoped.services.map((service) => service.service)).toEqual(["go"])
    expect(scoped.incidents.map((incident) => incident.id)).toEqual(["i1"])
    expect(scoped.state).toBe("degraded")
  })

  test("filters models without hiding the service state", () => {
    const scoped = scopeStatus(snapshot, { services: ["go"], models: ["model-a"] })

    expect(scoped.models.map((model) => model.id)).toEqual(["model-a"])
    expect(scoped.state).toBe("degraded")
  })

  test("a missing service in a history bucket is unknown", () => {
    const scoped = scopeStatus(snapshot, { services: ["free"], models: "all" })

    expect(scoped.history.map((cell) => cell.state)).toEqual(["outage", "unknown"])
  })

  test("an empty scope stays unknown", () => {
    const scoped = scopeStatus(snapshot, { services: [], models: "all" })

    expect(scoped.state).toBe("unknown")
    expect(scoped.services).toEqual([])
  })
})

describe("isStale", () => {
  test("a fresh fetch within the threshold is not stale", () => {
    expect(isStale(view(), 1_700_000_000_000 + 60_000)).toBe(false)
  })

  test("an old fetch is stale", () => {
    expect(isStale(view(), 1_700_000_000_000 + 181_000)).toBe(true)
  })

  test("the origin's own stale flag wins", () => {
    expect(isStale(view({ snapshot: { ...snapshot, stale: true } }), 1_700_000_000_000)).toBe(true)
  })

  test("a failed check keeps recent data until the last good fetch is out of the window", () => {
    const failed = (after: number) => view({ checkedAt: 1_700_000_000_000 + after, error: "HTTP 503" })

    expect(isStale(failed(60_000), 1_700_000_000_000 + 61_000)).toBe(false)
    expect(isStale(failed(180_000), 1_700_000_000_000 + 180_000)).toBe(false)
    // The failed check itself is recent, but it brought no data.
    expect(isStale(failed(180_000), 1_700_000_000_000 + 180_001)).toBe(true)
  })

  test("no snapshot is stale", () => {
    expect(isStale(view({ snapshot: null, fetchedAt: null }), 1)).toBe(true)
  })
})

describe("a model the feed calls unknown", () => {
  const feed = (service: "operational" | "unknown", ...models: Array<"operational" | "outage" | "unknown">): StatusSnapshot => ({
    ...snapshot,
    services: [
      {
        ...snapshot.services[0]!,
        state: service,
        models: models.map((state, index) => ({ id: `m${index}`, state, reason: "none" as const, speed: null })),
      },
    ],
  })
  const all = { services: ["go"], models: "all" as const }

  test("makes the scope degraded, not unknown, and stays unknown itself", () => {
    const scoped = scopeStatus(feed("operational", "operational", "unknown"), all)
    expect(scoped.state).toBe("degraded")
    expect(scoped.services[0]?.state).toBe("operational")
    expect(scoped.models[1]?.state).toBe("unknown")
  })

  test("an unknown service in a feed that answered is degraded too, and an outage still wins", () => {
    expect(scopeStatus(feed("unknown", "operational"), all).state).toBe("degraded")
    expect(scopeStatus(feed("operational", "unknown", "outage"), all).state).toBe("outage")
  })

  test("a feed without the watched service leaves nothing to judge", () => {
    expect(scopeStatus(feed("operational", "operational"), { services: ["payg"], models: "all" }).state).toBe("unknown")
  })

  test("counts only when it is watched", () => {
    expect(scopeStatus(feed("operational", "operational", "unknown"), { services: ["go"], models: ["m1"] }).state).toBe("degraded")
    expect(scopeStatus(feed("operational", "operational", "unknown"), { services: ["go"], models: ["m0"] }).state).toBe("operational")
  })
})
