import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { expect, it, onTestFinished } from "vitest"

import { activateRunner } from "./runner-update.js"

it("keeps the installed runner for a different device, a mismatched build or a busy legacy chat", async () => {
  const root = mkdtempSync(join(tmpdir(), "runner-update-"))
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  const data = join(root, "runner-data")
  const stage = join(root, "next")
  const runner = join(root, "runner")
  for (const dir of [data, stage, runner]) mkdirSync(dir)
  writeFileSync(join(runner, "VERSION"), "1.0.0")
  writeFileSync(join(stage, "BUILD.json"), JSON.stringify({ version: "1.1.0", buildNumber: 43 }))
  writeFileSync(
    join(data, "runner.json"),
    JSON.stringify({
      name: "old",
      serverUrl: "https://cloud.example",
      deviceId: "old",
      publicKey: "",
      secretKey: "",
      apiKey: "",
      chatKey: ""
    })
  )
  const target = "1.1.0-alpha.43"
  await expect(activateRunner(data, stage, "new", true, target)).rejects.toThrow("Sandbox changed")
  await expect(activateRunner(data, stage, "old", true, "1.1.0-alpha.44")).rejects.toThrow(
    "release"
  )
  expect(await activateRunner(data, stage, "old", false, target)).toBe(false)
  expect(readFileSync(join(runner, "VERSION"), "utf8")).toBe("1.0.0")
})
