import { describe, expect, test } from "bun:test"
import type { Plugin } from "@opencode/plugin/tui"
import type { FetchResult } from "../src/status/fetch"
import { resolveOptions } from "../src/status/options"
import type { ScopedStatus, StatusSnapshot, StatusView } from "../src/status/types"
import definition from "../src/tui"
import { createStatus } from "../src/tui/data"
import { footerLabel } from "../src/tui/mark"

const now = Date.now()

const snapshot: StatusSnapshot = {
  updatedAt: now,
  since: null,
  stale: false,
  state: "operational",
  services: [
    { service: "go", state: "operational", reason: "none", since: null, speed: null, models: [] },
  ],
  incidents: [],
  history: [],
}

const view: StatusView = {
  fetchedAt: now,
  checkedAt: now,
  staleAfterSeconds: 180,
  intervalSeconds: 60,
  apiUrl: "https://status.opencode.ai/api/status",
  snapshot,
  error: null,
}

const scoped: ScopedStatus = {
  state: "operational",
  services: [
    { service: "go", state: "operational", reason: "none", since: null, speed: null, models: [] },
  ],
  models: [],
  incidents: [],
  history: [],
}

describe("the TUI footer", () => {
  test("shows the same label as the desktop pill", () => {
    const options = resolveOptions({})

    expect(footerLabel(view, scoped, false, options)).toBe("[Go] 🟢")
    expect(footerLabel(view, scoped, true, options)).toBe("[Go] ❔️")
  })

  test("stays away before the first answer", () => {
    const options = resolveOptions({})

    expect(footerLabel(undefined, undefined, true, options)).toBeUndefined()
    expect(footerLabel({ ...view, snapshot: null, error: null }, undefined, true, options)).toBeUndefined()
    expect(footerLabel({ ...view, snapshot: null, error: "timed out" }, undefined, true, options)).toBe(
      "[Go] ❔️",
    )
  })
})

/** The raw feed the endpoint would answer with: one service in `state`. */
function feed(state: "operational" | "outage") {
  return {
    updatedAt: Date.now(),
    since: 0,
    stale: false,
    status: state,
    components: [
      { service: "go", status: state, reason: state === "outage" ? "errors" : "none", since: 987_654_321, models: [], breakdown: [], speed: {} },
    ],
    incidents: [],
    notes: [],
    history: [],
  }
}

function fakeContext(notification: () => void, options: Record<string, unknown> = {}): Plugin.Context {
  return {
    options,
    attention: {
      notify: async () => {
        notification()
        return { ok: true, notification: true, sound: false }
      },
    },
  } as unknown as Plugin.Context
}

/** A scripted fetch: each call answers with the next entry, then repeats the last one. */
function scripted(answers: FetchResult[]) {
  const urls: string[] = []
  const fetch = async (url: string): Promise<FetchResult> => {
    urls.push(url)
    return answers[Math.min(urls.length - 1, answers.length - 1)]!
  }
  return { fetch, urls }
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

describe("the TUI status controller", () => {
  test("polls the feed itself at start and on refresh", async () => {
    let notifications = 0
    const { fetch, urls } = scripted([{ ok: true, payload: feed("operational") }])

    const controller = createStatus(fakeContext(() => notifications++), fetch)
    await settle()

    expect(urls).toEqual(["https://status.opencode.ai/api/status"])
    expect(controller.view()?.snapshot).not.toBeNull()
    expect(controller.scoped()?.state).toBe("operational")
    expect(controller.stale()).toBe(false)
    expect(notifications).toBe(0)

    await controller.refresh()
    expect(urls).toHaveLength(2)
    expect(controller.busy()).toBe(false)

    controller.dispose()
  })

  test("a failed poll keeps the last snapshot and its state while the data is recent", async () => {
    const { fetch } = scripted([
      { ok: true, payload: feed("operational") },
      { ok: false, error: "timed out" },
    ])

    const controller = createStatus(fakeContext(() => undefined), fetch)
    await settle()
    await controller.refresh()

    expect(controller.view()?.snapshot).not.toBeNull()
    expect(controller.view()?.error).toBe("timed out")
    // The good answer is seconds old: the failure is named, the state stands.
    expect(controller.stale()).toBe(false)
    controller.dispose()
  })

  test("notifies on an outage when configured", async () => {
    let notifications = 0
    const { fetch } = scripted([{ ok: true, payload: feed("outage") }])

    const controller = createStatus(fakeContext(() => notifications++, { tuiNotify: "outage" }), fetch)
    await settle()

    expect(notifications).toBe(1)
    controller.dispose()
  })

  test("registers the footer and commands", async () => {
    const slots: string[] = []
    const commands: Array<{ id?: string }> = []
    // The full setup polls with the runtime's fetch; the test never reaches the network.
    const realFetch = globalThis.fetch
    globalThis.fetch = (async () => Response.json(feed("operational"))) as unknown as typeof fetch

    const context = {
      ...fakeContext(() => undefined),
      ui: {
        slot: (claim: Record<string, unknown>) => {
          slots.push(String(claim.append ?? claim.prepend ?? claim.before ?? claim.after ?? claim.replace ?? ""))
          return () => undefined
        },
      },
      keymap: {
        layer: (factory: () => { commands?: Array<{ id?: string }> }) => {
          commands.push(...(factory().commands ?? []))
        },
      },
    } as unknown as Plugin.Context

    const cleanup = await definition.setup(context)
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(definition.id).toBe("provider-status-tui")
    expect(slots).toEqual(["home.footer.status", "prompt.footer.status"])
    expect(commands.map((command) => command.id)).toEqual(["provider-status.open", "provider-status.refresh"])

    cleanup?.()
    globalThis.fetch = realFetch
  })
})
