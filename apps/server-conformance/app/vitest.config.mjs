import { mkdirSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

import { packageSources } from "../package-sources.mjs"

const bridge = fileURLToPath(new URL("blood-server.ts", import.meta.url))
const idling = fileURLToPath(new URL("idling.ts", import.meta.url))
const promptQueue = fileURLToPath(new URL("prompt-queue.ts", import.meta.url))
const pluginCatalog = fileURLToPath(new URL("plugin-catalog.ts", import.meta.url))
const pluginAppViews = fileURLToPath(new URL("plugin-app-views.ts", import.meta.url))
const vncDesktops = fileURLToPath(new URL("vnc-desktops.ts", import.meta.url))
const eagerSqlite = fileURLToPath(new URL("eager-sqlite.mjs", import.meta.url))
const setup = fileURLToPath(new URL("test-setup.ts", import.meta.url))
const server = fileURLToPath(new URL("../../server", import.meta.url))
const asksForServer = /^\.{1,2}\/(?:\.\.\/)*server\.js$/
const asksForSetupJobs = /\/(?:worktree-setup-jobs|archive-jobs)\.js$/

const asksForPromptQueue = /\/prompt-queue\.js$/

const asksForPluginCatalog = /\/plugin-catalog\.js$/

const asksForVncDesktops = /\/vnc-desktops\.js$/

const asksForPluginAppViews = /\/plugin-app-route-support\.js$/

const home = join(homedir(), ".cache/codevisor-blood-tests-home")
mkdirSync(home, { recursive: true })

const conformance = fileURLToPath(new URL(".", import.meta.url))
const isTestCode = (importer) => /(?:\.test|test-support)\.ts$/.test(importer)

const macOnly = ["computer-use", "ios-builds", "sandboxes", "screen-sharing", "simulators"]
const unixOnly = ["desktop-command", "desktop-setup", "linux-desktops", "managed-update"]
const unavailable = [
  ...(process.platform === "darwin" ? [] : macOnly),
  ...(process.platform === "win32" ? unixOnly : [])
]
const reachesRealServices = ["plugins/accounts/plugin-account-routes", "routes/harness-updates"]
const excluded = [
  ...unavailable.map((name) => `../server-conformance/app/${name}.test.ts`),
  ...reachesRealServices.map((name) => `src/${name}.test.ts`)
]

const bridged = {
  name: "blood-server",
  enforce: "pre",
  resolveId(source, importer) {
    if (importer === undefined) return null
    if (source === "better-sqlite3") return eagerSqlite
    if (importer.startsWith(conformance)) {
      if (source.startsWith(".")) return null
      return this.resolve(source, `${server}/src/server.ts`, { skipSelf: true })
    }
    if (asksForServer.test(source) && isTestCode(importer)) return bridge
    if (asksForPromptQueue.test(source) && isTestCode(importer)) return promptQueue
    if (asksForPluginCatalog.test(source) && isTestCode(importer)) return pluginCatalog
    if (asksForVncDesktops.test(source) && isTestCode(importer)) return vncDesktops
    if (asksForPluginAppViews.test(source) && isTestCode(importer)) return pluginAppViews
    if (asksForSetupJobs.test(source) && isTestCode(importer)) return idling
    return null
  }
}

export default {
  root: server,
  plugins: [bridged],
  resolve: packageSources,
  test: {
    env: { CODEVISOR_COMMAND_PRIORITY: "normal", HOME: home },
    include: ["src/**/*.test.ts", "../server-conformance/app/*.test.ts"],
    exclude: excluded,
    setupFiles: ["./src/test-setup.ts", setup],
    testTimeout: Number(process.env.BLOOD_TEST_TIMEOUT ?? 30_000),
    hookTimeout: 15_000,
    maxWorkers: Number(process.env.BLOOD_WORKERS ?? 6)
  }
}
