/**
 * The in-memory stores the two desktop halves share. `Store.Memory` lives as long as the app process,
 * survives a hot reload and is never written to disk; every window of the plugin reads the same copy.
 */

/** The app half's latest `StatusView`, or `null` before its first attempt. */
export const CACHE_STORE = "cache"

/** A window writes the current time here to ask the app half for a poll now. */
export const REFRESH_STORE = "refresh"

/** The app half's debug recording (`DiagState`), or `null` while the recording is off. */
export const DIAG_STORE = "diag-app"
