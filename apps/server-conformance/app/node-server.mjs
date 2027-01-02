#!/usr/bin/env node
import { readFileSync } from "node:fs"
import { connect } from "node:net"
import { join } from "node:path"

const repo = new URL("../../../", import.meta.url)
const built = (path) => import(new URL(path, repo).href)
const ofServer = (name) => built(`apps/server/dist/${name}.js`)
const ofPackage = (name, file = "index") => built(`packages/${name}/dist/${file}.js`)

const { parseLinuxMounts, systemDiskHost } = await ofPackage("worktrees")

const settings = JSON.parse(
  readFileSync(process.argv[process.argv.indexOf("--config") + 1], "utf8")
)
const { dataDirectory: data, homeDirectory: home } = settings
if (settings.updater?.appHosted) {
  process.env.CODEVISOR_APP_HOSTED = "1"
  process.env.CODEVISOR_APP_UPDATE_REQUEST_PATH = settings.updater.requestPath
}

if (settings.mountTable !== undefined) {
  systemDiskHost.platform = "linux"
  systemDiskHost.mounts = async () => parseLinuxMounts(readFileSync(settings.mountTable, "utf8"))
}

const { connectRunner } = await ofPackage("runner")
const { framedTransport } = await ofPackage("runner", "wire-frames")
const { makeAttachmentStore, makeDatabase } = await ofPackage("db")
const { makeMcpManager } = await ofPackage("mcp")
const { makeHarnessAuthManager } = await ofPackage("harness-manager")
const { makeBlobStore } = await ofPackage("sync")
const { makeGitHosts } = await ofPackage("git-hosts")
const { makeSkillStore } = await ofPackage("skills")
const { defaultServerConfig, startCodevisorServer } = await ofServer("server")
const { run } = await ofServer("server-context")
const { makeMachineStatsSampler } = await ofServer("infra/machine-stats")
const { makeToolIconStore } = await ofServer("infra/tool-icons")
const { makeLinkPreviewStore } = await ofServer("infra/link-previews")
const { makeUsageLimitsCache } = await ofServer("infra/usage-limits-cache")
const { makeSelfUpdater } = await ofServer("serve-self-updater")
const { systemNativeMcpManager } = await ofServer("serve-boot")

const runner = connectRunner({
  connect: () => framedTransport(connect(settings.runner.socket)),
  refreshLocalEnvironment: async () => undefined,
  launchEnvironment: (env) => env,
  terminalEnvironment: (env) => env,
  desktopResumed: async () => undefined,
  onTerminalsRestoring: () => undefined,
  onFault: (fault) => console.error("[runner]", fault.message),
  log: (line) => console.error(`[runner] ${line}`)
})
const db = await run(
  makeDatabase({ filename: join(data, "codevisor.sqlite"), serverId: settings.id })
)
const mcp = settings.tools
  ? makeMcpManager({
      db,
      dataDir: data,
      baseUrl: "http://127.0.0.1:43210",
      serverId: settings.id
    })
  : undefined
await runner.started

const services = {
  agents: runner.agents,
  attachments: makeAttachmentStore(data),
  db,
  checkouts: runner.checkouts,
  files: runner.files,
  terminal: runner.terminals,
  runnerEvents: runner.events,
  gitHosts: makeGitHosts({ toolsDir: join(data, "tools") }),
  ...(mcp && { mcp }),
  ...(mcp &&
    settings.findsTools && {
      nativeMcp: systemNativeMcpManager({ agents: runner.agents, dataDir: data, db, mcp })
    }),
  ...(settings.signIns && {
    auth: makeHarnessAuthManager({
      dataDir: data,
      db,
      agents: runner.agents,
      terminal: runner.terminals,
      preferDeviceCode: false,
      resolveEnv: async () => process.env,
      sharedAccounts: () => undefined,
      sharedProviders: () => undefined
    })
  }),
  ...(settings.skillsFolder && { skills: makeSkillStore({ dir: settings.skillsFolder }) }),
  ...(settings.sharedFilesFolder && { syncBlobs: makeBlobStore(settings.sharedFilesFolder) }),
  ...(settings.machineStats && { machineStats: makeMachineStatsSampler() }),
  ...(settings.webPages && {
    toolIcons: makeToolIconStore({ dir: join(data, "tool-icons") }),
    linkPreviews: makeLinkPreviewStore({ dir: join(data, "link-previews") })
  }),
  ...(settings.usageLimitMemory && { usageLimits: makeUsageLimitsCache() })
}
const server = await run(
  startCodevisorServer(
    services,
    defaultServerConfig({
      ...settings,
      onShutdownRequested: () => void stop(),
      updater:
        settings.updater &&
        makeSelfUpdater({
          currentVersion: settings.version,
          currentBuildNumber: settings.buildNumber,
          db,
          dataDir: data,
          serveArgs: []
        }),
      firstRunProjects: settings.firstRunProjects && {
        ...settings.firstRunProjects,
        homeDirectory: home,
        canReadFolder: async () => true
      }
    })
  )
)
console.log(`Codevisor server listening at ${server.url}`)

process.once("SIGTERM", stop)

async function stop() {
  await run(server.close)
  process.exit(0)
}
