import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { expect, onTestFinished, test, vi } from "vitest"

import { rebuildOnChange, workspaceSources } from "./source-rebuilds.ts"

async function folder() {
  const root = await mkdtemp(join(tmpdir(), "codevisor-source-rebuilds-"))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  return root
}

async function watched(build: () => Promise<unknown>) {
  const root = await folder()
  await writeFile(join(root, "main.ts"), "one")
  const failed = vi.fn()
  const rebuilds = await rebuildOnChange({ folders: [root], build, failed, everyMs: 5 })
  onTestFinished(rebuilds.stop)
  return { root, failed, rebuilds }
}

test("a changed source builds again, a changed test doesn't", async () => {
  const build = vi.fn(async () => {})
  const { root } = await watched(build)

  await writeFile(join(root, "main.ts"), "two, longer")
  await vi.waitFor(() => expect(build).toHaveBeenCalledTimes(1))
  await writeFile(join(root, "main.test.ts"), "test")
  await writeFile(join(root, "other.ts"), "new")
  await vi.waitFor(() => expect(build).toHaveBeenCalledTimes(2))
})

test("a failed build is reported and the next change builds again", async () => {
  const build = vi.fn(async () => {})
  build.mockRejectedValueOnce(new Error("broken"))
  const { root, failed } = await watched(build)

  await writeFile(join(root, "main.ts"), "two, longer")
  await vi.waitFor(() => expect(failed).toHaveBeenCalledWith(new Error("broken")))
  await writeFile(join(root, "main.ts"), "three, longer still")
  await vi.waitFor(() => expect(build).toHaveBeenCalledTimes(2))
})

test("the sources of the apps include the packages their packages need", async () => {
  const root = await realpath(await folder())
  const manifest = async (path: string, dependencies: Record<string, string>) => {
    await mkdir(join(root, path, "node_modules/@codevisor"), { recursive: true })
    await writeFile(join(root, path, "package.json"), JSON.stringify({ dependencies }))
    for (const name of Object.keys(dependencies)) {
      const target = join(root, "packages", name.replace("@codevisor/", ""))
      await symlink(target, join(root, path, "node_modules", name))
    }
  }
  await manifest("apps/cloud", { "@codevisor/api": "workspace:*" })
  await manifest("apps/mcp", { "@codevisor/api": "workspace:*" })
  await manifest("packages/api", { "@codevisor/sync": "workspace:*" })
  await manifest("packages/sync", { "@codevisor/api": "workspace:*" })

  const sources = await workspaceSources(root, ["apps/cloud", "apps/mcp"])

  expect(sources.toSorted()).toEqual(
    ["apps/cloud/src", "apps/mcp/src", "packages/api/src", "packages/sync/src"].map((path) =>
      join(root, path)
    )
  )
})
