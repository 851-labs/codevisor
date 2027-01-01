import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, describe, expect, it } from "vitest"

import {
  defaultInstallFsOperations,
  planRestart,
  replaceRuntime,
  resolveInstallRoot,
  stageRuntime
} from "./self-update.js"

const temporaryRoots: Array<string> = []
const makeTemporaryRoot = (): string => {
  const root = mkdtempSync(join(tmpdir(), "codevisor-self-update-"))
  temporaryRoots.push(root)
  return root
}

const writeRuntime = (root: string, version: string): void => {
  mkdirSync(join(root, "bin"), { recursive: true })
  writeFileSync(join(root, "VERSION"), `${version}\n`)
  writeFileSync(join(root, "main.js"), `// ${version}`)
  writeFileSync(join(root, "bin", "node"), "#!/bin/sh\n")
}

const install = async (options: Parameters<typeof stageRuntime>[0]): Promise<void> => {
  await stageRuntime(options)
  replaceRuntime(options.installRoot, options.fs)
}

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

describe("resolveInstallRoot", () => {
  it("resolves the directory of a packaged runtime entrypoint", () => {
    const root = makeTemporaryRoot()
    const installRoot = join(root, "codevisor")
    mkdirSync(installRoot)
    writeRuntime(installRoot, "1.0.0")

    expect(resolveInstallRoot(join(installRoot, "main.js"))).toBe(installRoot)
  })

  it("rejects entrypoints that are not packaged runtime roots", () => {
    const root = makeTemporaryRoot()
    const dist = join(root, "dist")
    mkdirSync(dist)
    writeFileSync(join(dist, "main.js"), "// dev")

    expect(resolveInstallRoot(join(dist, "main.js"))).toBeUndefined()
    expect(resolveInstallRoot(undefined)).toBeUndefined()
    expect(resolveInstallRoot("")).toBeUndefined()
  })
})

describe("planRestart", () => {
  it("uses the system manager for root processes under systemd", () => {
    expect(planRestart({ INVOCATION_ID: "abc123" }, 0)).toEqual({
      kind: "systemd",
      unit: "codevisor-server.service",
      userManager: false
    })
  })

  it("uses the user manager for non-root processes under systemd", () => {
    expect(planRestart({ INVOCATION_ID: "abc123" }, 1000)).toEqual({
      kind: "systemd",
      unit: "codevisor-server.service",
      userManager: true
    })
  })

  it("hands off directly outside systemd", () => {
    expect(planRestart({}, 0)).toEqual({ kind: "handoff" })
    expect(planRestart({ INVOCATION_ID: "" }, 0)).toEqual({ kind: "handoff" })
  })
})

describe("stageRuntime and replaceRuntime", () => {
  it("swaps the extracted runtime into the install root and cleans up", async () => {
    const root = makeTemporaryRoot()
    const installRoot = join(root, "codevisor")
    mkdirSync(installRoot)
    writeRuntime(installRoot, "1.0.0")

    await install({
      installRoot,
      extract: (destination) => {
        writeRuntime(destination, "2.0.0")
        return Promise.resolve()
      }
    })

    expect(readFileSync(join(installRoot, "VERSION"), "utf8")).toBe("2.0.0\n")
    expect(defaultInstallFsOperations.exists(`${installRoot}.next`)).toBe(false)
    expect(defaultInstallFsOperations.exists(`${installRoot}.previous`)).toBe(false)
  })

  it("keeps the old install when the extracted runtime is incomplete", async () => {
    const root = makeTemporaryRoot()
    const installRoot = join(root, "codevisor")
    mkdirSync(installRoot)
    writeRuntime(installRoot, "1.0.0")

    await expect(
      install({
        installRoot,
        extract: (destination) => {
          writeFileSync(join(destination, "main.js"), "// broken")
          return Promise.resolve()
        }
      })
    ).rejects.toThrow(/incomplete/)

    expect(readFileSync(join(installRoot, "VERSION"), "utf8")).toBe("1.0.0\n")
    expect(defaultInstallFsOperations.exists(`${installRoot}.next`)).toBe(false)
  })

  it("removes a partly extracted runtime when extraction fails", async () => {
    const root = makeTemporaryRoot()
    const installRoot = join(root, "codevisor")
    mkdirSync(installRoot)
    writeRuntime(installRoot, "1.0.0")

    await expect(
      install({
        installRoot,
        extract: (destination) => {
          writeFileSync(join(destination, "main.js"), "// partial")
          return Promise.reject(new Error("ENOSPC: no space left on device"))
        }
      })
    ).rejects.toThrow("ENOSPC")

    expect(readFileSync(join(installRoot, "VERSION"), "utf8")).toBe("1.0.0\n")
    expect(defaultInstallFsOperations.exists(`${installRoot}.next`)).toBe(false)
  })

  it("restores the old install when the final rename fails", async () => {
    const root = makeTemporaryRoot()
    const installRoot = join(root, "codevisor")
    mkdirSync(installRoot)
    writeRuntime(installRoot, "1.0.0")

    const renames: Array<[string, string]> = []
    await expect(
      install({
        installRoot,
        extract: (destination) => {
          writeRuntime(destination, "2.0.0")
          return Promise.resolve()
        },
        fs: {
          ...defaultInstallFsOperations,
          rename: (from, to) => {
            renames.push([from, to])
            if (to === installRoot && from === `${installRoot}.next`) {
              throw new Error("disk went away")
            }
            defaultInstallFsOperations.rename(from, to)
          }
        }
      })
    ).rejects.toThrow("disk went away")

    expect(renames).toEqual([
      [installRoot, `${installRoot}.previous`],
      [`${installRoot}.next`, installRoot],
      [`${installRoot}.previous`, installRoot]
    ])
    expect(readFileSync(join(installRoot, "VERSION"), "utf8")).toBe("1.0.0\n")
  })
})
