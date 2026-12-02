import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, describe, expect, it } from "vitest"

import { bundledPlugins, discardOrphanedBuildInfo } from "./dev-plugins.ts"

const cleanups: Array<() => Promise<unknown>> = []
afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((cleanup) => cleanup()))
})

const scratchRepo = async () => {
  const directory = await mkdtemp(join(tmpdir(), "codevisor-dev-plugins-test-"))
  cleanups.push(() => rm(directory, { recursive: true, force: true }))
  return directory
}

const addPlugin = async (
  repoRoot: string,
  name: string,
  files: { readonly server?: unknown; readonly packageJson?: boolean }
) => {
  const directory = join(repoRoot, "plugins", name)
  await mkdir(directory, { recursive: true })
  if (files.server !== undefined)
    await writeFile(join(directory, "server.json"), JSON.stringify(files.server))
  if (files.packageJson !== false) await writeFile(join(directory, "package.json"), "{}")
}

const bundling = (bundled: string, extra: Record<string, unknown> = {}) => ({
  name: `dev.codevisor/${bundled}`,
  _meta: { "dev.codevisor/plugin": { bundled, entry: "dist/main.js", ...extra } }
})

describe("bundledPlugins", () => {
  it("lists every plugin a server.json bundles, including dev-only and flagged ones", async () => {
    const repoRoot = await scratchRepo()
    await addPlugin(repoRoot, "slack", {
      server: bundling("slack", { featureFlag: "slackPlugin" })
    })
    await addPlugin(repoRoot, "gmail", { server: bundling("gmail") })
    await addPlugin(repoRoot, "test-events", { server: bundling("test-events", { devOnly: true }) })

    expect(await bundledPlugins(repoRoot)).toEqual(["gmail", "slack", "test-events"])
  })

  it("skips libraries and remote servers that the server doesn't launch from dist", async () => {
    const repoRoot = await scratchRepo()
    await addPlugin(repoRoot, "kit", {})
    await addPlugin(repoRoot, "remote", { server: { name: "example/remote", _meta: {} } })
    await addPlugin(repoRoot, "linear", { server: bundling("linear") })
    await writeFile(join(repoRoot, "plugins", "popular.json"), "{}")

    expect(await bundledPlugins(repoRoot)).toEqual(["linear"])
  })

  it("is empty without a plugins folder", async () => {
    expect(await bundledPlugins(await scratchRepo())).toEqual([])
  })

  it("fails when a server.json bundles a folder that isn't a package", async () => {
    const repoRoot = await scratchRepo()
    await addPlugin(repoRoot, "gmail", { server: bundling("missing") })

    await expect(bundledPlugins(repoRoot)).rejects.toThrow(
      "The bundled plugin missing has no plugins/missing/package.json"
    )
  })
})

describe("discardOrphanedBuildInfo", () => {
  it("deletes build info left behind by a deleted dist, so tsc emits again", async () => {
    const repoRoot = await scratchRepo()
    await addPlugin(repoRoot, "kit", {})
    await addPlugin(repoRoot, "linear", { server: bundling("linear") })
    await writeFile(join(repoRoot, "plugins", "kit", "tsconfig.tsbuildinfo"), "{}")
    await writeFile(join(repoRoot, "plugins", "linear", "tsconfig.tsbuildinfo"), "{}")
    await mkdir(join(repoRoot, "plugins", "linear", "dist"))

    expect(await discardOrphanedBuildInfo(repoRoot)).toEqual(["kit"])
    expect(await readdir(join(repoRoot, "plugins", "kit"))).toEqual(["package.json"])
    expect(await readdir(join(repoRoot, "plugins", "linear"))).toContain("tsconfig.tsbuildinfo")
  })
})
