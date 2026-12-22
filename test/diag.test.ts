import { describe, expect, test } from "bun:test"
import { createRecorder, parseDiagState, redact } from "../src/status/diag"
import { DEFAULT_API_URL, debugEnabled, resolveOptions } from "../src/status/options"

describe("the debug recording", () => {
  test("records nothing while off, and drops its entries when switched off", () => {
    const recorder = createRecorder({ gapMs: 10 })
    recorder.record("ignored")
    expect(recorder.entries()).toEqual([])

    expect(recorder.set(true)).toBe(true)
    expect(recorder.set(true)).toBe(false)
    recorder.record("kept")
    expect(recorder.entries().map((entry) => entry.event)).toEqual(["recording-on", "kept"])

    recorder.set(false)
    expect(recorder.entries()).toEqual([])
  })

  test("keeps the newest entries, oldest first", () => {
    const recorder = createRecorder({ gapMs: 10, limit: 3 })
    recorder.set(true)
    for (const event of ["a", "b", "c", "d"]) recorder.record(event)

    expect(recorder.entries().map((entry) => entry.event)).toEqual(["b", "c", "d"])
  })

  test("records a timer that ran too late, not one on time", () => {
    let now = 1000
    const recorder = createRecorder({ gapMs: 10_000, now: () => now })
    recorder.set(true)
    now += 2000
    recorder.tick()
    expect(recorder.entries()).toHaveLength(1)

    now += 600_000
    recorder.tick()
    expect(recorder.entries().at(-1)).toEqual({ at: now, event: "timer-gap", data: { ms: 600_000 } })
  })

  test("reads a shared recording back and drops what does not fit", () => {
    expect(parseDiagState(null)).toBeNull()
    expect(parseDiagState({ beat: "x", events: [{ at: 1, event: "ok" }, { at: "1", event: "bad" }, 7] })).toEqual({
      beat: null,
      events: [{ at: 1, event: "ok" }],
    })
  })

  test("is off by default, only `true` enables it, and the setting wins both ways", () => {
    expect(resolveOptions({ debug: "yes" }).debug).toBe(false)
    const on = resolveOptions({ debug: true })
    const off = resolveOptions({})

    expect(debugEnabled(on, {})).toBe(true)
    expect(debugEnabled(on, { debug: false })).toBe(false)
    expect(debugEnabled(off, { debug: true })).toBe(true)
  })

  test("a report names no custom address and no file path", () => {
    const custom = "https://mirror.example.internal/status?key=abc"
    const text = redact(
      `GET ${custom} failed: no route to mirror.example.internal at C:\\Users\\Some One\\plugin\\app.js and /home/someone/app.js`,
      custom,
    )

    for (const secret of ["mirror", "abc", "Some", "One", "someone"]) expect(text).not.toContain(secret)
    expect(redact(`GET ${DEFAULT_API_URL}`, DEFAULT_API_URL)).toBe(`GET ${DEFAULT_API_URL}`)
  })
})
