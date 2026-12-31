import { fileURLToPath } from "node:url"

import { packageSources } from "../package-sources.mjs"

const bridge = fileURLToPath(new URL("blood-provider.ts", import.meta.url))
const waits = fileURLToPath(new URL("cdp-waits.ts", import.meta.url))
const automation = fileURLToPath(new URL("../../../packages/automation", import.meta.url))
const asksForProvider = /\/browser-use-provider\.js$/
const asksForWaits = /\/browser-cdp-test-support\.js$/
const hasNoPictureInsideCode =
  /^(?!.*(?:captures an element|captures one element|pointer out of the picture))/
const usesProvider = /\/(?:browser-chrome-test-support|[^/]+\.chrome\.test)\.ts$/

const bridged = {
  name: "blood-browser",
  enforce: "pre",
  resolveId(source, importer) {
    if (importer === undefined || !usesProvider.test(importer)) return null
    if (asksForWaits.test(source)) return waits
    return asksForProvider.test(source) ? bridge : null
  }
}

export default {
  root: automation,
  plugins: [bridged],
  resolve: packageSources,
  test: {
    include: ["src/**/*.chrome.test.ts"],
    testNamePattern: hasNoPictureInsideCode,
    testTimeout: 30_000,
    hookTimeout: 60_000,
    maxWorkers: 3
  }
}
