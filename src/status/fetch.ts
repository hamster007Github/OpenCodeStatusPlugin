/**
 * The CLI's request to the status feed, with the runtime's `fetch`.
 *
 * The desktop's app half sends the same request with the host's HTTP client (`src/psy/app.ts`); the
 * endpoint sends no CORS header, so a window never sends it. No credentials are sent, and no HTML
 * is read: the JSON endpoint is the only source.
 */

/** `status` is the HTTP status where the client reports one; only the debug recording reads it. */
export type FetchResult = { ok: true; payload: unknown; status?: number } | { ok: false; error: string; status?: number }

const DEFAULT_TIMEOUT_MS = 10_000

function describe(error: unknown): string {
  if (error instanceof Error) {
    if (error.name === "AbortError" || error.name === "TimeoutError") return "timed out"
    return error.message
  }
  return "request failed"
}

export async function fetchStatus(input: {
  url: string
  signal?: AbortSignal | undefined
  timeoutMs?: number
}): Promise<FetchResult> {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), input.timeoutMs ?? DEFAULT_TIMEOUT_MS)
  const forward = () => controller.abort()

  if (input.signal?.aborted) controller.abort()
  input.signal?.addEventListener("abort", forward, { once: true })

  try {
    const response = await fetch(input.url, {
      method: "GET",
      headers: { accept: "application/json" },
      redirect: "follow",
      signal: controller.signal,
    })

    if (!response.ok) return { ok: false, error: `HTTP ${response.status}` }

    return { ok: true, payload: await response.json() }
  } catch (error) {
    return { ok: false, error: describe(error) }
  } finally {
    clearTimeout(timeout)
    input.signal?.removeEventListener("abort", forward)
  }
}
