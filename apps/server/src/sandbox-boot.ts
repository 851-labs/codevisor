import { randomUUID } from "node:crypto"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"

import {
  CloudApiError,
  rewriteMachineInviteServer,
  type MachineRoles
} from "@codevisor/cloud-client"
import type { CodevisorDatabaseService } from "@codevisor/db"
import { makeGitHosts } from "@codevisor/git-hosts"
import {
  appleContainerAdapter,
  containerCliHost,
  downloadTart,
  managedContainerToolchain,
  managedTart,
  systemContainerCandidates,
  systemTart,
  tartAdapter,
  tartCliHost,
  tartOrchardAdapter,
  tartOrchardApiClient,
  type ContainerHost,
  type ContainerImages,
  type SandboxAdapter,
  type SandboxProviderId,
  type TartImages,
  type TartInstall
} from "@codevisor/sandboxes"
import type { BlobStore } from "@codevisor/sync"
import { machineGitEnvironment } from "@codevisor/worktrees"

import { makeCloudSandboxAgents } from "./infra/cloud-sandbox-agents.js"
import { makeCloudSandboxClient } from "./infra/cloud-sandbox-client.js"
import { signsInFromCloud } from "./infra/credential-pointers.js"
import { scheduleEnvironmentUpload, uploadedProjects } from "./infra/environment-upload.js"
import { makeSavedGitSignIns } from "./infra/git-sign-ins.js"
import type { MachineEnrollment } from "./infra/machine-enrollment.js"
import type { MachineLink } from "./infra/machine-link.js"
import { machineReleaseChannel } from "./infra/release-channel.js"
import { inModeOfChat } from "./infra/sandbox-agent-mode.js"
import { FIRST_AGENT_WAIT, pushRemainingAgents } from "./infra/sandbox-agents.js"
import { importSandboxArchives } from "./infra/sandbox-archive-import.js"
import { storeSandboxArchive } from "./infra/sandbox-archive.js"
import type { SandboxCatalogDeps } from "./infra/sandbox-catalog.js"
import { scheduleCheckpoints, workspaceDeletedTeller } from "./infra/sandbox-checkpoint.js"
import { restoreFromCloud } from "./infra/sandbox-cloud-restore.js"
import {
  hostsLocally,
  makeSandboxAdapters,
  makeSandboxConnections
} from "./infra/sandbox-connections.js"
import { makeSandboxCredentials } from "./infra/sandbox-credentials.js"
import { handOffCloudSandboxes } from "./infra/sandbox-handoff.js"
import {
  appBundleOf,
  containerImages,
  STABLE_SERVER_MANIFEST_URL,
  tartImages,
  type TartImageSettings
} from "./infra/sandbox-image.js"
import { makeSandboxLocalWorkspaces, type SandboxEvents } from "./infra/sandbox-local-workspaces.js"
import { joinSandboxManagerElection, makeSandboxManagement } from "./infra/sandbox-manager-link.js"
import { restoreSandboxPackage } from "./infra/sandbox-package-restore.js"
import { wakeSandboxPeer } from "./infra/sandbox-peers.js"
import { makeRetainedAccounts } from "./infra/sandbox-retained-accounts.js"
import { makeSavedChatsStore } from "./infra/sandbox-saved-chats-store.js"
import { makeSavedWorkStore } from "./infra/sandbox-saved-work.js"
import { makeSandboxSettings } from "./infra/sandbox-settings.js"
import {
  announceSandboxRecords,
  awaitingHandoff,
  makeSandboxRecordStore,
  managedHere
} from "./infra/sandbox-store.js"
import { pushOneWaySync } from "./infra/sandbox-sync.js"
import { makeSandboxes, type SandboxDeps } from "./infra/sandboxes.js"
import type { SandboxesService } from "./routes/sandboxes.js"
import type { CloudServerControl } from "./server-context-types.js"
import { run } from "./server-context.js"

const watchIntervalMs = 30 * 1000
const electionRetryMs = 1000

export interface SandboxBootOptions {
  readonly db: CodevisorDatabaseService
  readonly dataDir: string
  readonly serverId: string
  readonly machineName: () => string
  readonly cloud: Required<Pick<CloudServerControl, "deviceId" | "machines" | "removePeer">>
  readonly enrollment: MachineEnrollment
  readonly link: MachineLink
  readonly roles: MachineRoles
  readonly syncBlobs: BlobStore
  readonly env: NodeJS.ProcessEnv
}

export const startSandboxes = (
  options: SandboxBootOptions
): SandboxesService & { readonly start: () => void } => {
  const events: SandboxEvents = { publish: () => Promise.resolve() }
  let environmentUpload: { readonly nudge: () => void } | undefined
  const recordsChanged = announceSandboxRecords(events)
  const records = makeSandboxRecordStore(options.db, {
    serverId: options.serverId,
    changed: recordsChanged
  })
  const settings = makeSandboxSettings(options.db, options.serverId)
  const adapters = makeSandboxAdapters(
    sandboxAdapters(
      { install: tartInstall(options), images: tartImages(imageSettings(options.env)) },
      { host: containerHost(options), images: containerImageRecipes(options.env) }
    ),
    (id) => !needsAppleSilicon(id) || isAppleSilicon()
  )
  const providerAccounts = makeRetainedAccounts(options.db, settings)
  const connections = makeSandboxConnections(adapters, {
    accounts: settings.accounts,
    account: providerAccounts.account
  })
  const projects = {
    get: async (projectId: string) =>
      (await run(options.db.listProjects)).find(
        (project) => project.id.toLowerCase() === projectId.toLowerCase()
      )
  }
  const gitSignIns = makeSavedGitSignIns(
    makeGitHosts({ toolsDir: join(options.dataDir, "tools") }),
    machineGitEnvironment
  )
  const managed = managedHere(records)
  const localWorkspaces = makeSandboxLocalWorkspaces(options.db, projects, events)
  const savedWork = makeSavedWorkStore(options.dataDir)
  const savedChats = makeSavedChatsStore(options.dataDir)
  const remoteTools: SandboxDeps["remoteTools"] = {
    call: async (machineId, tool, args, sessionId) =>
      toolJson(
        await options.link.invoke(
          machineId,
          tool,
          await inModeOfChat(options.db, tool, args, sessionId),
          {
            machineId: options.serverId,
            machineName: options.machineName(),
            ...(sessionId === undefined ? {} : { sessionId })
          }
        )
      )
  }
  const releaseChannel = machineReleaseChannel(options.dataDir, options.db, options.env)
  const machines = makeSandboxes({
    records: managed,
    management: makeSandboxManagement({
      roles: options.roles,
      cloud: options.cloud,
      link: options.link,
      serverId: options.serverId,
      machineName: options.machineName,
      hostLocal: (provider) => hostsLocally(adapters.get(provider)?.definition)
    }),
    connections,
    providerAccounts,
    profiles: { get: settings.profile },
    serverId: options.serverId,
    account: {
      ownerDeviceId: options.cloud.deviceId,
      presences: () => options.cloud.machines() ?? [],
      invite: async (provider) => inviteFor(options, provider),
      remove: async (deviceId) => removeQuietly(options, deviceId)
    },
    remoteTools,
    projects,
    localWorkspaces,
    savedWork,
    savedChats,
    sync: (remote, firstHarness) =>
      pushOneWaySync({ db: options.db, blobs: options.syncBlobs }, remote, firstHarness),
    syncDeferred: (remote, order) =>
      pushRemainingAgents({ db: options.db }, remote, order, {
        ...FIRST_AGENT_WAIT,
        sleep: (ms) => delay(ms)
      }),
    credentials: makeSandboxCredentials({ db: options.db, gitSignIns }, (line) =>
      console.log(line)
    ),
    gitSignIns,
    machineName: options.machineName,
    bootstrap: bootstrapSettings(options.env),
    releaseChannel,
    clock: { now: Date.now, sleep: (ms) => delay(ms) },
    newId: randomUUID,
    log: (line) => console.log(line)
  })
  const cloudGuest = signsInFromCloud(options.dataDir, options.env)
  let checking: Promise<void> | undefined
  let again = false
  const tick = (): void => {
    if (checking !== undefined) {
      again = true
      return
    }
    checking = machines
      .sweep()
      .then(() => machines.watch())
      .then(() => (cloudGuest ? cloudAgents.startWaiting() : undefined))
      .catch((cause: unknown) => console.log(`Sandbox check failed: ${String(cause)}`))
      .finally(() => {
        checking = undefined
        if (again) {
          again = false
          tick()
        }
      })
  }
  const joinElection = joinSandboxManagerElection(options, tick)
  const catalog: SandboxCatalogDeps = {
    settings,
    adapters,
    connections,
    serverId: options.serverId,
    sandboxesUsing: async (accountId) =>
      (await managed.list()).filter((record) => record.accountId === accountId).length,
    retireSandboxes: machines.retireProvider,
    newId: randomUUID,
    now: Date.now
  }
  const cloudSandboxes = makeCloudSandboxClient({ dataDir: options.dataDir, env: options.env })
  const cloudAgents = makeCloudSandboxAgents({
    cloud: cloudSandboxes,
    remoteTools,
    serverId: options.serverId,
    changed: recordsChanged,
    log: (line) => console.log(line)
  })
  return {
    sandboxes: machines,
    releaseChannel,
    ...(cloudGuest
      ? {
          checkpoint: scheduleCheckpoints(cloudSandboxes),
          workspaceDeleted: workspaceDeletedTeller(cloudSandboxes, delay)
        }
      : {}),
    wakeMachine: (machineId) => wakeSandboxPeer(options, cloudSandboxes, machines, machineId),
    storeArchive: (request, local) =>
      storeSandboxArchive(
        {
          dataDir: options.dataDir,
          cloud: cloudSandboxes,
          local,
          serverId: options.serverId,
          clock: { now: Date.now, sleep: (ms) => delay(ms) },
          log: (line) => console.log(line)
        },
        request
      ),
    restorePackage: (request, local) =>
      restoreSandboxPackage(
        {
          cloud: cloudSandboxes,
          local,
          serverId: options.serverId,
          clock: { now: Date.now, sleep: (ms) => delay(ms) },
          log: (line) => console.log(line)
        },
        request
      ),
    catalog,
    cloud: {
      exchange: cloudSandboxes.exchange,
      awaitingHandoff: () => awaitingHandoff(records),
      restore: (workspaceId, sandboxId, workspaceName) =>
        restoreFromCloud(
          {
            cloud: cloudSandboxes,
            savedWork,
            savedChats,
            localWorkspaces,
            remoteTools,
            clock: { now: Date.now, sleep: (ms) => delay(ms) },
            log: (line) => console.log(line)
          },
          workspaceId,
          sandboxId,
          workspaceName
        ),
      startAgentWhenReady: cloudAgents.startWhenReady
    },
    bindEvents: (publish) => {
      events.publish = publish
    },
    environmentChanged: () => environmentUpload?.nudge(),
    start: () => {
      if (!cloudGuest)
        environmentUpload = scheduleEnvironmentUpload(
          {
            db: options.db,
            blobs: options.syncBlobs,
            gitSignIns,
            cloud: cloudSandboxes,
            projects: async () => uploadedProjects(await run(options.db.listProjects))
          },
          (line) => console.log(line),
          async () => {
            const handed = await handOffCloudSandboxes({ settings, records, cloud: cloudSandboxes })
            await cloudAgents.startWaiting()
            for (const change of handed.changes) {
              void events.publish("sync.changed", change.namespace, change)
            }
            await importSandboxArchives({
              cloud: cloudSandboxes,
              machines: options.cloud.machines(),
              dataDir: options.dataDir,
              savedWork,
              hasProject: async (projectId) => (await projects.get(projectId)) !== undefined,
              localWorkspaces,
              log: (line) => console.log(line)
            })
          }
        )
      tick()
      setInterval(tick, watchIntervalMs).unref()
      const joining = setInterval(() => {
        if (joinElection()) clearInterval(joining)
      }, electionRetryMs)
      joining.unref()
    }
  }
}

interface TartSettings {
  readonly install: TartInstall
  readonly images: TartImages
}

interface ContainerSettings {
  readonly host: ContainerHost
  readonly images: ContainerImages
}

const sandboxAdapters = (
  tart: TartSettings,
  containers: ContainerSettings
): ReadonlyArray<SandboxAdapter> => [
  tartAdapter(tartCliHost(tart.install), tart.images),
  appleContainerAdapter(containers.host, containers.images),
  tartOrchardAdapter(tartOrchardApiClient)
]

const tartInstall = (options: SandboxBootOptions): TartInstall => {
  const override = options.env["CODEVISOR_TART_PATH"]
  return override === undefined
    ? managedTart(join(options.dataDir, "tools"), downloadTart)
    : systemTart(override)
}

const containerHost = (options: SandboxBootOptions): ContainerHost =>
  containerCliHost(
    managedContainerToolchain(
      join(options.dataDir, "tools"),
      systemContainerCandidates(options.env["CODEVISOR_CONTAINER_PATH"], options.env["PATH"])
    )
  )

const containerImageRecipes = (env: NodeJS.ProcessEnv): ContainerImages => {
  const artifactsUrl = developmentSettings(env)?.artifactsUrl
  return containerImages(artifactsUrl === undefined ? {} : { artifactsUrl })
}

const needsAppleSilicon = (id: SandboxProviderId): boolean =>
  id === "tart" || id === "apple-container"

const isAppleSilicon = (): boolean => process.platform === "darwin" && process.arch === "arm64"

const inviteFor = async (
  options: SandboxBootOptions,
  provider: SandboxProviderId
): Promise<string> => {
  const { code } = await options.enrollment.invite({ ephemeral: { provider } })
  const cloudUrl = developmentSettings(options.env)?.cloudUrl
  return cloudUrl === undefined ? code : rewriteMachineInviteServer(code, cloudUrl)
}

const removeQuietly = async (options: SandboxBootOptions, deviceId: string): Promise<void> => {
  try {
    await options.cloud.removePeer(deviceId)
  } catch (cause) {
    if (cause instanceof CloudApiError && cause.status === 404) return
    throw cause
  }
}

interface DevelopmentSandboxSettings {
  readonly instance: string
  readonly artifactsUrl: string | undefined
  readonly cloudUrl: string | undefined
}

const developmentSettings = (env: NodeJS.ProcessEnv): DevelopmentSandboxSettings | undefined => {
  const instance = env["CODEVISOR_DEV_INSTANCE_ID"]
  if (instance === undefined) return undefined

  return {
    instance,
    artifactsUrl: env["CODEVISOR_DEV_EPHEMERAL_ARTIFACTS_URL"],
    cloudUrl: env["CODEVISOR_DEV_EPHEMERAL_CLOUD_URL"]
  }
}

const bootstrapSettings = (env: NodeJS.ProcessEnv) => {
  const development = developmentSettings(env)
  if (development === undefined) return {}

  return {
    ...developmentInstaller(development.artifactsUrl),
    serverEnvironment: developmentServerEnvironment(env, development)
  }
}

const imageSettings = (env: NodeJS.ProcessEnv): TartImageSettings => {
  const appPath = env["CODEVISOR_EPHEMERAL_APP_PATH"] ?? appBundleOf(process.execPath)
  const development = developmentSettings(env)
  if (development?.artifactsUrl === undefined) {
    return { appPath, serverIdentityUrl: STABLE_SERVER_MANIFEST_URL }
  }

  return {
    appPath,
    serverIdentityUrl: `${development.artifactsUrl}/codevisor-server-darwin-arm64.tar.gz.sha256`,
    ...developmentInstaller(development.artifactsUrl),
    developmentInstance: `${development.instance}-sandbox`
  }
}

const developmentInstaller = (artifactsUrl: string | undefined) => {
  if (artifactsUrl === undefined) return {}

  return {
    installUrl: `${artifactsUrl}/install.sh`,
    installEnvironment: { CODEVISOR_SERVER_ARCHIVE_BASE: artifactsUrl, CODEVISOR_VERSION: "dev" }
  }
}

const developmentServerEnvironment = (
  env: NodeJS.ProcessEnv,
  development: DevelopmentSandboxSettings
): Record<string, string> => {
  const caFile = env["CODEVISOR_NET_CA_FILE"]
  const cloudUrl = development.cloudUrl
  return {
    ...(caFile === undefined ? {} : { CODEVISOR_NET_CA_PEM: readFileSync(caFile, "utf8") }),
    ...(cloudUrl === undefined ? {} : { CODEVISOR_DEV_CLOUD_URL: cloudUrl }),
    CODEVISOR_DEV_INSTANCE_ID: `${development.instance}-sandbox`
  }
}

const toolJson = (result: unknown): unknown => {
  const text = mcpText(result)
  if (text === undefined) return result
  try {
    return JSON.parse(text) as unknown
  } catch {
    return text
  }
}

const mcpText = (result: unknown): string | undefined => {
  if (typeof result !== "object" || result === null || !("content" in result)) return undefined
  const [first] = Array.isArray(result.content) ? (result.content as unknown[]) : []
  if (typeof first !== "object" || first === null || !("text" in first)) return undefined
  return typeof first.text === "string" ? first.text : undefined
}
