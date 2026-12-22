/**
 * Builds the desktop half into `dist/gui/`: `plugin.toml`, `init.js` and `locales/*.json`.
 *
 * The host evaluates `init.js` as a script with `require` for its own modules, so the bundle is an
 * IIFE. The source stores its half in `__out.half`; the wrapper below declares `__out` and assigns it
 * to `module.exports`. `@opencode/*` stays external.
 */
import { cp, mkdir, rm, writeFile } from "node:fs/promises"
import { version } from "../package.json"
import { de, en } from "../src/i18n"

const out = "dist/gui"

await rm(out, { recursive: true, force: true })
await mkdir(`${out}/locales`, { recursive: true })

/** Bundles one half into one plain script that exports `__out.half`. */
async function half(entry: string, file: string) {
  const result = await Bun.build({
    entrypoints: [entry],
    format: "iife",
    target: "browser",
    external: ["@opencode/*"],
    define: { __PLUGIN_VERSION__: JSON.stringify(version) },
    minify: false,
  })

  if (!result.success) {
    for (const log of result.logs) console.error(log)
    process.exit(1)
  }

  const [bundle] = result.outputs
  if (!bundle) throw new Error(`the bundler produced no output for ${entry}`)

  const body = await bundle.text()
  await writeFile(`${out}/${file}`, `var __out = {};\n${body}\nmodule.exports = __out.half;\n`)
}

await half("src/psy/init.ts", "init.js")
await half("src/psy/app.ts", "app.js")
await cp("gui/plugin.toml", `${out}/plugin.toml`)
await writeFile(`${out}/locales/en.json`, `${JSON.stringify(en, null, 2)}\n`)
await writeFile(`${out}/locales/de.json`, `${JSON.stringify(de, null, 2)}\n`)

console.log(`built ${out}/init.js`)
