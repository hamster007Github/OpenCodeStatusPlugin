import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"

const root = join(import.meta.dir, "..")
const read = (path: string) => readFileSync(join(root, path), "utf8")

/** The three places a version lives must agree, or a release ships a mismatched manifest. */
describe("the release metadata", () => {
  const version = (JSON.parse(read("package.json")) as { version: string }).version

  test("the manifest of the window half carries the package version", () => {
    expect(read("gui/plugin.toml")).toMatch(new RegExp(`^version\\s*=\\s*"${version.replaceAll(".", "\\.")}"`, "m"))
  })

  test("the changelog has an entry for the package version", () => {
    expect(read("CHANGELOG.md")).toContain(`## [${version}]`)
  })

  test("the pinned plugin package is exact, so the build is reproducible", () => {
    const pkg = JSON.parse(read("package.json")) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> }
    const pinned = pkg.dependencies?.["@opencode/plugin"] ?? pkg.devDependencies?.["@opencode/plugin"]

    expect(pinned).toMatch(/^\d+\.\d+\.\d+$/)
  })
})
