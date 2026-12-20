import { expect, it } from "vitest"

import { codexHarness, piHarness } from "./harness-catalog-direct.js"
import { harnessCatalog } from "./harness-catalog.js"
import { harnessForWindows, installCommand, upgradeCommand } from "./harness-install.js"

it("installs native Codex noninteractively on Windows and retains the npm option", () => {
  const codex = harnessForWindows(codexHarness)
  expect(codex.installMethods).toEqual([
    { kind: "curl", command: codex.installHint },
    { kind: "npm", packageName: "@openai/codex" }
  ])
  expect(codex.installHint).toContain("CODEX_NON_INTERACTIVE='1'")
  expect(codex.installHint).toContain("https://chatgpt.com/codex/install.ps1")
  expect(codex.fallbackPaths).toContain("%LOCALAPPDATA%/Programs/OpenAI/Codex/bin/codex.exe")
})

it("retains install flags for npm-only Windows harnesses", () => {
  expect(harnessForWindows(piHarness).installHint).toContain("--ignore-scripts")
})

it("offers a Windows installation route or explains why the harness is unavailable", () => {
  const catalog = harnessCatalog.map(harnessForWindows)
  expect(
    catalog
      .filter((entry) => entry.disabledReason)
      .map(({ id }) => id)
      .toSorted()
  ).toEqual(["construct", "openhands"])
  for (const entry of catalog) {
    if (entry.disabledReason) {
      expect(entry.installMethods).toBeUndefined()
      expect(entry.installHint).toBeUndefined()
      continue
    }
    if (entry.id === "poolside") {
      expect(entry.installMethods).toBeUndefined()
      expect(entry.installHint).toContain("https://downloads.poolside.ai/pool/install.ps1")
      expect(entry.installHint).not.toContain("POOL_INSTALL_ACCEPT_EULA")
      continue
    }
    const [method] = entry.installMethods ?? []
    if (!method) throw new Error(`Missing Windows installer for ${entry.name}`)
    expect(entry.installHint).toEqual(installCommand(method, "win32"))
    expect(entry.installHint).not.toMatch(/\|\s*(ba)?sh\b|\bbrew\b|\$\{id\}/)
    if (method.kind === "curl") {
      expect(entry.fallbackPaths?.some((path) => path.startsWith("%LOCALAPPDATA%/"))).toBe(true)
    }
  }
})

it("uses the Windows npm launcher for installs and upgrades", () => {
  const spec = { kind: "npm", packageName: "agent", additionalPackages: ["@tools/cli"] } as const
  expect(installCommand(spec, "win32")).toBe("npm.cmd install -g agent @tools/cli")
  expect(upgradeCommand(spec, "win32")).toBe("npm.cmd install -g agent@latest @tools/cli@latest")
  expect(installCommand(spec, "linux")).toBe("npm install -g agent @tools/cli")
})
