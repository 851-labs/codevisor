import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"

import { describe, expect, it, vi } from "vitest"

import {
  checkBrewLatest,
  checkGithubLatest,
  checkNpmLatest,
  checkPypiLatest,
  checkReleaseChannelLatest,
  detectBrewPackage,
  detectInstallOrigin,
  isNewerVersion,
  type FetchLike
} from "./harness-update-sources.js"

const jsonResponse = (body: unknown, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
  text: async () => JSON.stringify(body)
})

const fetchStub =
  (routes: Record<string, unknown>): FetchLike =>
  async (url) => {
    const body = routes[url]
    return body === undefined ? jsonResponse({ error: "not found" }, 404) : jsonResponse(body)
  }

const failingFetch: FetchLike = async () => {
  throw new Error("offline")
}

describe("isNewerVersion", () => {
  it("compares dotted numeric cores and tolerates prefixes/suffixes", () => {
    expect(isNewerVersion("0.145.0", "0.144.5")).toBe(true)
    expect(isNewerVersion("v2.0.0", "1.9.9")).toBe(true)
    expect(isNewerVersion("1.2.3", "1.2.3")).toBe(false)
    expect(isNewerVersion("1.2.3-beta.1", "1.2.3")).toBe(false)
    expect(isNewerVersion("26.715.52143", "26.715.31925")).toBe(true)
    expect(isNewerVersion("1.2.1", "1.2")).toBe(true)
    expect(isNewerVersion("1.2", "1.2.1")).toBe(false)
  })

  it("ranks a release above pre-releases of the same core", () => {
    expect(isNewerVersion("0.1.94", "0.1.94-rc.37")).toBe(true)
    expect(isNewerVersion("0.1.94", "0.1.94-alpha.42")).toBe(true)
    expect(isNewerVersion("0.1.94-rc.37", "0.1.94")).toBe(false)
    expect(isNewerVersion("0.1.95-alpha.1", "0.1.94")).toBe(true)
  })

  it("orders pre-release identifiers per semver", () => {
    expect(isNewerVersion("0.1.94-rc.2", "0.1.94-rc.1")).toBe(true)
    expect(isNewerVersion("0.1.94-rc.10", "0.1.94-rc.9")).toBe(true)
    expect(isNewerVersion("0.1.94-rc.9", "0.1.94-rc.10")).toBe(false)
    expect(isNewerVersion("0.1.94-rc.1", "0.1.94-alpha.50")).toBe(true)
    expect(isNewerVersion("0.1.94-alpha.50", "0.1.94-rc.1")).toBe(false)
    expect(isNewerVersion("0.1.94-alpha.50", "0.1.94-alpha.50")).toBe(false)
    expect(isNewerVersion("1.0.0-alpha.1", "1.0.0-alpha")).toBe(true)
    expect(isNewerVersion("1.0.0-alpha", "1.0.0-alpha.1")).toBe(false)
    expect(isNewerVersion("1.0.0-alpha", "1.0.0-1")).toBe(true)
    expect(isNewerVersion("1.0.0-1", "1.0.0-alpha")).toBe(false)
    expect(isNewerVersion("1.2.3+build.5", "1.2.3")).toBe(false)
  })
})

describe("latest-version checkers", () => {
  it("reads PyPI versions and ignores unavailable or malformed packages", async () => {
    const fetchImpl = fetchStub({
      "https://pypi.org/pypi/mistral-vibe/json": { info: { version: "2.24.1" } },
      "https://pypi.org/pypi/empty/json": { info: {} }
    })
    await expect(checkPypiLatest("mistral-vibe", fetchImpl)).resolves.toEqual({
      channel: "stable",
      latestVersion: "2.24.1"
    })
    await expect(checkPypiLatest("missing", fetchImpl)).resolves.toEqual({})
    await expect(checkPypiLatest("empty", fetchImpl)).resolves.toEqual({})
    await expect(
      checkPypiLatest("offline", async () => {
        throw new Error("offline")
      })
    ).resolves.toEqual({})
  })

  it("reads npm dist-tags", async () => {
    const fetchImpl = fetchStub({
      "https://registry.npmjs.org/@openai/codex": { "dist-tags": { latest: "0.99.0" } }
    })
    await expect(checkNpmLatest("@openai/codex", "latest", fetchImpl)).resolves.toEqual({
      channel: "latest",
      latestVersion: "0.99.0"
    })
    await expect(checkNpmLatest("@nope/nope", "latest", fetchImpl)).resolves.toEqual({})
  })

  it("reads brew formulas and falls back to casks", async () => {
    const fetchImpl = fetchStub({
      "https://formulae.brew.sh/api/formula/block-goose-cli.json": {
        versions: { stable: "1.24.0" }
      },
      "https://formulae.brew.sh/api/cask/codex.json": { version: "0.98.0" }
    })
    await expect(checkBrewLatest("block-goose-cli", fetchImpl)).resolves.toEqual({
      channel: "stable",
      latestVersion: "1.24.0"
    })
    await expect(checkBrewLatest("codex", fetchImpl)).resolves.toEqual({
      channel: "stable",
      latestVersion: "0.98.0"
    })
    await expect(checkBrewLatest("missing", fetchImpl)).resolves.toEqual({})
  })

  it("reads GitHub releases and strips tag prefixes", async () => {
    const fetchImpl = fetchStub({
      "https://api.github.com/repos/block/goose/releases/latest": { tag_name: "v1.24.0" }
    })
    await expect(checkGithubLatest("block/goose", fetchImpl)).resolves.toEqual({
      channel: "stable",
      latestVersion: "1.24.0"
    })
  })

  it("stays silent when the network itself fails", async () => {
    await expect(checkNpmLatest("@openai/codex", "latest", failingFetch)).resolves.toEqual({})
    await expect(checkGithubLatest("block/goose", failingFetch)).resolves.toEqual({})
    await expect(checkBrewLatest("codex", failingFetch)).resolves.toEqual({})
  })

  it("stays silent on responses without usable versions", async () => {
    const fetchImpl = fetchStub({
      "https://registry.npmjs.org/tagless": { name: "tagless" },
      "https://api.github.com/repos/x/versionless/releases/latest": { tag_name: "stable" },
      "https://api.github.com/repos/x/tagless/releases/latest": {},
      "https://formulae.brew.sh/api/formula/hollow.json": { versions: {} },
      "https://formulae.brew.sh/api/cask/hollow.json": { version: "" }
    })
    await expect(checkNpmLatest("tagless", "latest", fetchImpl)).resolves.toEqual({})
    await expect(checkGithubLatest("x/versionless", fetchImpl)).resolves.toEqual({})
    await expect(checkGithubLatest("x/tagless", fetchImpl)).resolves.toEqual({})
    await expect(checkBrewLatest("hollow", fetchImpl)).resolves.toEqual({})
  })

  it("reads a release channel's plain-text version pointer", async () => {
    const base = "https://downloads.example.com/releases"
    const pointers: Record<string, string> = {
      [`${base}/latest`]: "2.1.314\n",
      [`${base}/stable`]: "2.1.308",
      [`${base}/broken`]: "<Error>NoSuchKey</Error>"
    }
    const fetchImpl: FetchLike = async (url) => {
      const body = pointers[url]
      if (body === undefined) return jsonResponse({}, 404)
      return { ...jsonResponse({}), text: async () => body }
    }

    await expect(checkReleaseChannelLatest(base, "latest", fetchImpl)).resolves.toEqual({
      channel: "latest",
      latestVersion: "2.1.314"
    })
    await expect(checkReleaseChannelLatest(base, "stable", fetchImpl)).resolves.toEqual({
      channel: "stable",
      latestVersion: "2.1.308"
    })
    await expect(checkReleaseChannelLatest(base, "broken", fetchImpl)).resolves.toEqual({})
    await expect(checkReleaseChannelLatest(base, "missing", fetchImpl)).resolves.toEqual({})
    await expect(checkReleaseChannelLatest(base, "latest", failingFetch)).resolves.toEqual({})
  })
})

describe("detectInstallOrigin", () => {
  it("recognizes Windows package and per-user paths", () => {
    const options = { home: "C:\\Users\\dev", realpath: (path: string) => path }
    expect(
      detectInstallOrigin("C:\\npm\\node_modules\\@openai\\codex\\bin\\codex.js", options)
    ).toBe("npm")
    expect(detectInstallOrigin("C:\\Users\\dev\\.local\\bin\\a.exe", options)).toBe("curl")
    expect(detectInstallOrigin("C:\\Users\\dev\\uv\\tools\\a\\a.exe", options)).toBe("uv")
  })

  const home = "/Users/dev"

  it("recognizes uv tool environments before the generic home-directory origin", () => {
    expect(
      detectInstallOrigin("/Users/dev/.local/bin/vibe-acp", {
        home,
        realpath: () => "/Users/dev/.local/share/uv/tools/mistral-vibe/bin/vibe-acp"
      })
    ).toBe("uv")
  })

  it("classifies npm globals behind brew-node symlinks as npm, not brew", () => {
    expect(
      detectInstallOrigin("/opt/homebrew/bin/gemini", {
        home,
        realpath: () => "/opt/homebrew/lib/node_modules/@google/gemini-cli/dist/index.js"
      })
    ).toBe("npm")
  })

  it("classifies brew-owned binaries via Cellar/Caskroom", () => {
    expect(
      detectInstallOrigin("/opt/homebrew/bin/goose", {
        home,
        realpath: () => "/opt/homebrew/Cellar/block-goose-cli/1.0.0/bin/goose"
      })
    ).toBe("brew")
    expect(
      detectInstallOrigin("/opt/homebrew/bin/codex", {
        home,
        realpath: () => "/opt/homebrew/Caskroom/codex/0.98.0/codex"
      })
    ).toBe("brew")
  })

  it("classifies app-bundled binaries", () => {
    expect(
      detectInstallOrigin("/Applications/ChatGPT.app/Contents/Resources/codex", {
        home,
        realpath: (path) => path
      })
    ).toBe("appBundle")
  })

  it("classifies home-dot-directory installs as curl and plain home paths as standalone", () => {
    expect(
      detectInstallOrigin("/Users/dev/.local/bin/claude", { home, realpath: (path) => path })
    ).toBe("curl")
    expect(
      detectInstallOrigin("/Users/dev/.codex/packages/standalone/releases/1/codex", {
        home,
        realpath: (path) => path
      })
    ).toBe("curl")
    expect(detectInstallOrigin("/Users/dev/bin/tool", { home, realpath: (path) => path })).toBe(
      "standalone"
    )
  })

  it("classifies system paths and unknowns", () => {
    expect(detectInstallOrigin("/usr/local/bin/thing", { home, realpath: (path) => path })).toBe(
      "standalone"
    )
    expect(detectInstallOrigin("/srv/agents/thing", { home, realpath: (path) => path })).toBe(
      "unknown"
    )
  })

  it("uses the real filesystem resolver and process HOME by default", () => {
    const realHome = realpathSync(mkdtempSync(join(tmpdir(), "codevisor-updater-home-")))
    try {
      vi.stubEnv("HOME", realHome)
      mkdirSync(join(realHome, ".tool", "bin"), { recursive: true })
      writeFileSync(join(realHome, ".tool", "bin", "tool"), "")
      mkdirSync(join(realHome, "bin"))
      symlinkSync(join(realHome, ".tool", "bin", "tool"), join(realHome, "bin", "tool"))

      expect(detectInstallOrigin(join(realHome, "bin", "tool"))).toBe("curl")

      vi.stubEnv("HOME", undefined)
      expect(detectInstallOrigin("/srv/.tool/bin/tool", { realpath: (path) => path })).toBe(
        "unknown"
      )
      expect(
        detectInstallOrigin(join(homedir(), ".opencode", "bin", "opencode"), {
          realpath: (path) => path
        })
      ).toBe("curl")
    } finally {
      vi.unstubAllEnvs()
      rmSync(realHome, { force: true, recursive: true })
    }
  })

  it("falls back to the literal path when realpath fails", () => {
    expect(
      detectInstallOrigin("/opt/homebrew/Cellar/x/1/bin/x", {
        home,
        realpath: () => {
          throw new Error("ENOENT")
        }
      })
    ).toBe("brew")
  })
})

describe("detectBrewPackage", () => {
  it("preserves exact formula and cask channels from resolved symlinks", () => {
    expect(
      detectBrewPackage("/opt/homebrew/bin/claude", {
        realpath: () => "/opt/homebrew/Caskroom/claude-code@latest/2.1.216/claude"
      })
    ).toEqual({ cask: true, formula: "claude-code@latest" })
    expect(
      detectBrewPackage("/opt/homebrew/bin/claude", {
        realpath: () => "/opt/homebrew/Caskroom/claude-code/2.1.206/claude"
      })
    ).toEqual({ cask: true, formula: "claude-code" })
    expect(
      detectBrewPackage("/usr/local/bin/tool", {
        realpath: () => "/usr/local/Cellar/tool@2/2.4.0/bin/tool"
      })
    ).toEqual({ cask: false, formula: "tool@2" })
  })

  it("returns undefined when Homebrew does not own the binary", () => {
    expect(
      detectBrewPackage("/Users/dev/.local/bin/claude", { realpath: (path) => path })
    ).toBeUndefined()
    expect(
      detectBrewPackage("/opt/homebrew/bin/claude", {
        realpath: () => "/opt/homebrew/Caskroom/claude;echo-owned/1/claude"
      })
    ).toBeUndefined()
  })

  it("resolves real symlinks by default and tolerates missing paths", () => {
    const dir = mkdtempSync(join(tmpdir(), "codevisor-brew-"))
    try {
      const cellarBinary = join(dir, "Cellar/tool/1.0.0/bin/tool")
      mkdirSync(join(dir, "Cellar/tool/1.0.0/bin"), { recursive: true })
      writeFileSync(cellarBinary, "#!/bin/sh\n")
      const link = join(dir, "tool")
      symlinkSync(cellarBinary, link)
      expect(detectBrewPackage(link)).toEqual({ cask: false, formula: "tool" })
      expect(detectBrewPackage(join(dir, "does-not-exist"))).toBeUndefined()
    } finally {
      rmSync(dir, { force: true, recursive: true })
    }
  })
})
