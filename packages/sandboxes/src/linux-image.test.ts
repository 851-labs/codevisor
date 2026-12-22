import { execFile } from "node:child_process"
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { promisify } from "node:util"

import { afterEach, expect, it, vi } from "vitest"

import { bootstrapScript, resolveSandboxRelease } from "./bootstrap.js"
import { linuxImageInstall } from "./linux-image.js"

afterEach(() => vi.unstubAllGlobals())

it("keeps private installers and development builds out of provider images", async () => {
  const fetcher = vi.fn()
  vi.stubGlobal("fetch", fetcher)
  await expect(
    resolveSandboxRelease(
      { installUrl: "https://dev.test/install" },
      { linuxImage: true, runner: true }
    )
  ).resolves.toEqual({})
  await expect(
    resolveSandboxRelease(
      { installEnvironment: { CODEVISOR_VERSION: "dev" } },
      { linuxImage: true, runner: true }
    )
  ).resolves.toEqual({})
  expect(fetcher).not.toHaveBeenCalled()
})

it("falls back to a regular install when the public stable manifest is unavailable or unsafe", async () => {
  const fetcher = vi
    .fn()
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce(Response.json({ version: "0.1.2 && exit 0" }))
  vi.stubGlobal("fetch", fetcher)
  await expect(resolveSandboxRelease({}, { linuxImage: true, runner: true })).resolves.toEqual({})
  await expect(resolveSandboxRelease({}, { linuxImage: true, runner: true })).resolves.toEqual({})
})

it.each([
  undefined,
  "https://example.org/updates/v0.1.121-alpha.3139",
  "https://updates.codevisor.dev/updates/v0.1.120"
])(
  "keeps the alpha server when the runner URL is absent or mismatched (%s)",
  async (runnerArchiveBaseURL) => {
    const version = "0.1.121-alpha.3139"
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(Response.json({ version, runnerArchiveBaseURL, runnerProtocol: 1 }))
    )
    await expect(
      resolveSandboxRelease({ releaseChannel: "alpha" }, { linuxImage: true, runner: true })
    ).resolves.toEqual({
      linuxServerVersion: version,
      installEnvironment: {
        CODEVISOR_VERSION: version,
        CODEVISOR_SERVER_ARCHIVE_BASE: "https://updates.codevisor.dev/updates/v" + version
      }
    })
  }
)

it.runIf(process.getuid?.() !== 0 && process.platform !== "win32")(
  "only skips installation for a complete runtime of the requested version",
  async () => {
    const home = await mkdtemp(join(tmpdir(), "cv-server-image-"))
    try {
      const runtime = join(home, ".codevisor", "server")
      const bin = join(runtime, "bin")
      const local = join(home, ".local", "bin")
      await mkdir(bin, { recursive: true })
      await mkdir(local, { recursive: true })
      for (const name of ["codevisor", "codevisor-server", "node"]) {
        await writeFile(join(bin, name), "#!/bin/sh\nexit 0\n", { mode: 0o755 })
      }
      await symlink(join(bin, "codevisor"), join(local, "codevisor"))
      const installer = join(home, "install.sh")
      await writeFile(installer, 'echo "installed $CODEVISOR_VERSION"')
      const version = "0.1.120"
      const script = bootstrapScript({
        machineName: "test",
        inviteCode: "unused",
        installUrl: pathToFileURL(installer).href,
        linuxServerVersion: version,
        installEnvironment: { CODEVISOR_VERSION: version }
      })
      const run = async (command: string) =>
        (await promisify(execFile)("sh", ["-c", command], { env: { ...process.env, HOME: home } }))
          .stdout
      const boot = () => run(script)
      const build = () =>
        run('curl() { echo "fetch attempted"; return 1; }\n' + linuxImageInstall(version))
      await writeFile(join(runtime, "VERSION"), version)
      expect(await build()).toContain("fetch attempted")
      expect(await boot()).toContain("installed 0.1.120")
      await writeFile(join(runtime, "main.js"), "server")
      expect(await build()).toBe("")
      const warm = await boot()
      expect(warm).toContain("Using Codevisor 0.1.120 from the sandbox image")
      expect(warm).not.toContain("installed")
      await writeFile(join(runtime, "VERSION"), "0.1.119")
      expect(await build()).toContain("fetch attempted")
      expect(await boot()).toContain("installed 0.1.120")
    } finally {
      await rm(home, { force: true, recursive: true })
    }
  }
)
