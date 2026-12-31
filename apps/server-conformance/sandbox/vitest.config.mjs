import { fileURLToPath } from "node:url"

import { packageSources } from "../package-sources.mjs"

const bridge = fileURLToPath(new URL("blood-executor.ts", import.meta.url))
const automation = fileURLToPath(new URL("../../../packages/automation", import.meta.url))
const asksForExecutor = /\/code-executor\.js$/
const usesExecutor = /(?:\.test|computer-use-repl|browser-repl)\.ts$/

const bridged = {
  name: "blood-executor",
  enforce: "pre",
  resolveId(source, importer) {
    if (importer === undefined) return null
    return asksForExecutor.test(source) && usesExecutor.test(importer) ? bridge : null
  }
}

export default {
  root: automation,
  plugins: [bridged],
  resolve: packageSources,
  test: {
    include: ["src/**/*.test.ts", "../../apps/server-conformance/sandbox/*.test.ts"],
    exclude: ["src/**/*.chrome.test.ts"],
    testTimeout: 15_000,
    maxWorkers: 4
  }
}
