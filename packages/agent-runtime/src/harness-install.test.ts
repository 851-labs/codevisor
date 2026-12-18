import { expect, it } from "vitest"

import { codexHarness, piHarness } from "./harness-catalog-direct.js"
import { harnessCatalog } from "./harness-catalog.js"
import { harnessForWindows, installCommand, upgradeCommand } from "./harness-install.js"

it("presents the npm installer and drops shell-only instructions on Windows", () => {
  const codex = harnessForWindows(codexHarness)
  expect(codex.installMethods).toEqual([{ kind: "npm", packageName: "@openai/codex" }])
  expect(codex.installHint).toBe("npm.cmd install -g @openai/codex")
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
