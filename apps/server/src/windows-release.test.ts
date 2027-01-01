import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

import { describe, expect, it } from "vitest"

import {
  activeWindowsRelease,
  selectedBuildPath,
  windowsNode,
  windowsRelease,
  windowsReleaseDirectory
} from "./windows-release.js"
import { windowsGuard } from "./windows-update.js"

const url = "https://updates.codevisor.dev/updates/v1.0.0/codevisor-server-windows-x64.tar.gz"
const release = {
  version: "1.0.0",
  buildNumber: 18,
  archiveURL: url,
  checksumURL: url + ".sha256"
}

const writeBuild = (root: string, buildNumber: number, target = "windows-x64") => {
  const path = join(root, "apps", "server", "dist", "BUILD.json")
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, JSON.stringify({ target, buildNumber }))
}

describe("Windows server updates", () => {
  it("requires a numbered Windows release and a matching checksum on the update server", () => {
    expect(windowsRelease(release)).toBe(true)
    expect(windowsRelease({ ...release, checksumURL: undefined })).toBe(false)
    expect(windowsRelease({ ...release, buildNumber: 0 })).toBe(false)
    for (const archiveURL of [
      url.replace("windows", "linux"),
      url.replace("https:", "http:"),
      url.replace("codevisor.dev", "example.com")
    ]) {
      expect(windowsRelease({ ...release, archiveURL, checksumURL: archiveURL + ".sha256" })).toBe(
        false
      )
    }
  })

  it("uses the selected build on restart only if it is newer, complete and for this platform", ({
    onTestFinished
  }) => {
    const dir = mkdtempSync(join(tmpdir(), "codevisor-windows-update-"))
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
    const install = join(dir, "original")
    const staged = join(dir, "server-updates", windowsReleaseDirectory(18))
    writeBuild(install, 17)
    writeFileSync(selectedBuildPath(dir), "18\n")

    expect(activeWindowsRelease(install, dir)).toBe(install)
    writeBuild(staged, 18)
    expect(activeWindowsRelease(install, dir)).toBe(install)
    mkdirSync(dirname(windowsNode(staged)), { recursive: true })
    writeFileSync(windowsNode(staged), "")
    expect(activeWindowsRelease(install, dir)).toBe(staged)
    writeBuild(staged, 18, "linux-x64")
    expect(activeWindowsRelease(install, dir)).toBe(install)
    writeBuild(staged, 19)
    expect(activeWindowsRelease(install, dir)).toBe(install)
    writeBuild(staged, 18)
    writeBuild(install, 20)
    expect(activeWindowsRelease(install, dir)).toBe(install)
  })
})

describe("Windows update guard", () => {
  it("leaves archives without the executable on the existing restart path", ({
    onTestFinished
  }) => {
    const root = mkdtempSync(join(tmpdir(), "windows-unguarded-"))
    onTestFinished(() => rmSync(root, { recursive: true, force: true }))
    expect(windowsGuard(root, root, undefined, undefined)).toBeUndefined()
  })

  for (const kind of ["installed", "selected"])
    it("keeps the " + kind + " server for rollback", ({ onTestFinished }) => {
      const dir = mkdtempSync(join(tmpdir(), "windows guarded-"))
      onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
      const versions = join(dir, "server-updates")
      const old = kind === "installed" ? join(dir, "original") : join(versions, "windows-17")
      const staged = join(versions, "windows-18")
      const guard = join(staged, "libexec", "codevisor-update.exe")
      mkdirSync(dirname(guard), { recursive: true })
      writeFileSync(guard, "")
      writeBuild(old, 17)
      const launcher = join(old, "apps", "server", "dist", "windows-launcher.js")
      const entry = join(dirname(launcher), "main.js")
      writeFileSync(launcher, "")
      expect(() => windowsGuard(staged, dir, entry, 16)).toThrow("current Windows server")
      expect(windowsGuard(staged, dir, entry, 17)).toEqual({
        kind: "guarded",
        guard,
        installRoot: old,
        pointer: {
          path: selectedBuildPath(dir),
          versions,
          installed: kind === "installed" ? old : versions,
          staged,
          launcher
        }
      })
    })
})
