import { expect, it } from "vitest"

import { serverReleaseFromManifest } from "./release-source.js"

const targets = (name: string) => ({
  "linux-x64": { archiveURL: `https://updates.example/${name}` }
})

it("takes the last version before the change first, and then the one after it", () => {
  const next = { crossesFrom: 50, version: "1.0.0", buildNumber: 60, targets: targets("blood") }
  const manifest = { version: "0.4.0", buildNumber: 50, targets: targets("last"), next }
  const buildFor = (currentBuild?: number, target = "linux-x64") =>
    serverReleaseFromManifest(manifest, target, currentBuild)?.buildNumber

  expect(buildFor(49)).toBe(50)
  expect(buildFor()).toBe(50)
  expect(buildFor(50)).toBe(60)
  expect(buildFor(60)).toBe(60)
  expect(buildFor(50, "darwin-x64")).toBeUndefined()
})
