import { randomUUID } from "node:crypto"
import { hostname } from "node:os"
import { join } from "node:path"

import type { ProviderFactory } from "@codevisor/agent-runtime"
import {
  GATEWAY_CHANNEL_TYPE,
  FLEET_EXEC_TASK_PATH,
  type Project,
  type HubInboxItem,
  type InboxOAuthResult,
  type AgentStarter
} from "@codevisor/api"
import { execTaskFinishedMessage, fromMachine } from "@codevisor/chat-core/session-event-messages"
import {
  requestOverGatewayChannel,
  CloudMachineConnection,
  type MachineConnectionState
} from "@codevisor/cloud-client"
import { machineChannelHandlers } from "@codevisor/cloud-client/node-proxy"
import { nodeSocketFactory } from "@codevisor/cloud-client/node-socket"
import {
  compressPayload,
  decompressPayload,
  loadPeerKeyPins,
  prepareMachineTunnel
} from "@codevisor/cloud-client/node-tunnel"
import type { MachineSessionRoutes, ServedMachineRoutes } from "@codevisor/machine-routes"
import {
  makeFleet,
  type FeedGate,
  type FleetCloud,
  type SkillEntry
} from "@codevisor/mcp/gateway-core"

import { openEventJournal } from "../event-journal.js"
import { makeEventDelivery } from "../runner-events.js"
import type { RunnerHost, RunnerServices } from "../runner-host.js"
import { machineServices } from "../runner-process.js"
import { retireUnusedCheckout } from "./agent-checkout.js"
import { agentGateway } from "./agent-gateway.js"
import { syncProjectBranch } from "./branch-sync.js"
import { openChatBindings } from "./chat-bindings.js"
import { makeChatCommands } from "./chat-commands.js"
import { starterIn } from "./chat-control-state.js"
import { chatInbox, runnerKeys } from "./chat-inbox.js"
import { chatNotifier, type NotifyChat } from "./chat-notices.js"
import { chatRecoveryClient } from "./chat-recovery.js"
import { uploadChatEvents, type ChatUploads } from "./chat-uploads.js"
import { claudeInstaller, codexInstaller } from "./claude-install.js"
import { startManagedGit } from "./managed-git.js"
import { managedProject, runnerVersion } from "./managed-project.js"
import { managedRequest } from "./managed-request.js"
import { withRunnerArtifacts } from "./runner-artifacts.js"
import { makeRunnerFiles } from "./runner-files.js"
import { runnerGateway, type AnswerMachineCall } from "./runner-gateway.js"
import { withGeneratedImages } from "./runner-generated-images.js"
import { runnerMachineTools } from "./runner-machine-tools.js"
import type { ProjectNavigation } from "./runner-navigation.js"
import { runnerPlugins, type LocalPluginSource } from "./runner-plugins.js"
import { runnerShell } from "./runner-shell.js"
import { runnerSkillRoutes } from "./runner-skill-routes.js"
import { makeRunnerSkills } from "./runner-skills.js"
import { runnerWork } from "./runner-work.js"
import { sessionRoutes } from "./session-routes.js"
import {
  discoverEndpoints,
  readStandaloneConfig,
  STANDALONE_CONFIG_FILE
} from "./standalone-config.js"

export type { ChatNotice, NotifyChat } from "./chat-notices.js"

export interface ManagedMachine {
  readonly machine: { id: string; name: string }
  readonly dataDir: string
  readonly services: RunnerServices
  readonly project?: Project | undefined
  readonly sandboxId?: string | undefined
  readonly sessions: MachineSessionRoutes
  readonly notifyChat?: NotifyChat | undefined
  readonly cwd: (id: string) => string | undefined
  readonly starterOf?: (chatId: string) => AgentStarter | undefined
  readonly secretKey: string
  readonly ack: (ids: readonly string[], results: readonly InboxOAuthResult[]) => void
  readonly refresh: () => Promise<void>
  readonly state: () => MachineConnectionState | undefined
  readonly fleet: FleetCloud
  readonly serverUrl: string
  readonly request: (
    method: string,
    path: string,
    body?: unknown,
    signal?: AbortSignal
  ) => Promise<unknown>
}
export interface ManagedRoutes extends ServedMachineRoutes {
  readonly projectNavigation: ProjectNavigation
  readonly localPlugin: LocalPluginSource
  readonly skills: () => Promise<ReadonlyArray<SkillEntry>>
  readonly feed: FeedGate
  readonly answerMachineCall: AnswerMachineCall
  readonly connected: () => Promise<void>
  readonly receive: (frame: HubInboxItem) => void
}
export type ServeManagedMachine = (options: ManagedMachine) => Promise<ManagedRoutes>

export interface StandaloneOptions {
  readonly serve: ServeManagedMachine
  readonly dataDir: string
  readonly waitForConnection?: boolean
  readonly committed?: Promise<void>
  readonly providerFactories?: ReadonlyArray<ProviderFactory>
  readonly log?: (line: string) => void
  readonly onState?: (state: MachineConnectionState) => void
}

export interface StandaloneRunner {
  readonly pauseForUpdate: () => Promise<void>
  readonly uploaded: () => Promise<void>
  readonly stop: () => Promise<void>
}

const standaloneHost: RunnerHost = {
  launchEnvironment: async (env) => env,
  terminalEnvironment: async (env) => env,
  desktopResumed: async () => undefined,
  restoringTerminals: () => undefined
}

export const startStandaloneRunner = async (
  options: StandaloneOptions
): Promise<StandaloneRunner> => {
  const log = options.log ?? ((line: string) => console.log(`[runner] ${line}`))
  const config = readStandaloneConfig(options.dataDir)
  const device = { deviceId: config.deviceId, name: config.name || hostname() }
  const endpoints = await discoverEndpoints(config.serverUrl)
  const journal = openEventJournal(join(options.dataDir, "runner-events"), { log })
  const delivery = makeEventDelivery(journal)
  const services = machineServices(standaloneHost, options.dataDir, options.providerFactories)
  const bindings = openChatBindings(options.dataDir)
  const keys = runnerKeys(config, bindings)
  const cloud = { api: () => endpoints.api, apiKey: config.apiKey, keyFor: keys.keyFor }
  const { project } = config
  const files =
    project && makeRunnerFiles(cloud, project.sandboxId, config.chatKey, options.dataDir)
  const managed = project
    ? managedProject(project, services.runtime, cloud, options.dataDir, device)
    : undefined
  const git = project && (await startManagedGit(options.dataDir, project, cloud))
  const branches = project?.repoUrl ? syncProjectBranch(project, cloud, log) : undefined
  let connection: CloudMachineConnection | undefined
  const machine = { id: config.deviceId, name: device.name }
  const cloudSkills = project && makeRunnerSkills(cloud, project.sandboxId)
  const savedSkills =
    cloudSkills &&
    (async (): Promise<SkillEntry[]> => {
      const [saved, local] = await Promise.all([cloudSkills(), routes.skills()])
      const names = new Set(local.map((entry) => entry.name))
      return [...local, ...saved.filter((entry) => !names.has(entry.name))]
    })
  const feed: FeedGate = { enabled: () => routes.feed.enabled() }
  const skillRoutes = savedSkills && runnerSkillRoutes(savedSkills, feed)
  const fleetCloud: FleetCloud = {
    machines: () => connection?.machines(),
    request: (id, body, signal) =>
      requestOverGatewayChannel(
        () => {
          if (!connection) throw new Error("Machine disconnected")
          return connection.openChannel(id, GATEWAY_CHANNEL_TYPE)
        },
        body,
        signal ? { signal } : {}
      )
  }
  const fleet = makeFleet({
    cloud: fleetCloud,
    now: Date.now,
    isSelf: (m) => m.deviceId === machine.id
  })
  const onEvent = (id: string, messageId: string, text: string) => {
    if (!bindings.get(id)) return
    void sessions
      .agentRequest(id, "prompt", "?event=1", { messageId, text, delivery: "queue" })
      .catch(() => log("Could not deliver task completion to " + id))
  }
  const work = runnerWork({
    dataDir: options.dataDir,
    bindings,
    commands: () => shell.commands()
  })
  const shell = runnerShell({
    dataDir: options.dataDir,
    lastWorkedAt: work.lastWorkedAt,
    onTask: async (id, event) => {
      if (id === machine.id) {
        if (event.task.state !== "running")
          onEvent(
            event.sessionId,
            "exec-" + event.task.taskId,
            fromMachine(execTaskFinishedMessage(event), machine).text
          )
        return
      }
      const peer = fleet.byId(id)
      if (peer)
        await fleet.invoke(peer, FLEET_EXEC_TASK_PATH, event, {
          machineId: machine.id,
          machineName: machine.name
        })
    }
  })
  const plugins = (chatId: string) =>
    runnerPlugins(sessions.agentRequest, chatId, files, routes.localPlugin)

  const machineTools =
    managed &&
    savedSkills &&
    runnerMachineTools({
      savedSkills,
      feed,
      plugins,
      shell,
      bindings,
      checkouts: services.checkouts,
      machine,
      project: managed.project,
      request: (...args) => sessions.agentRequest(...args),
      baseUrl: () => routes.baseUrl
    })
  const agents =
    project &&
    (await agentGateway({
      machine,
      local: machineTools?.invoke,
      project: managed?.project,
      savedSkills,
      feed,
      cloud: fleetCloud,
      plugins,
      starterOf: starterIn(bindings),
      onEvent,
      request: (...args) => sessions.agentRequest(...args),
      root: project.folderPath,
      dataDir: options.dataDir,
      install: claudeInstaller(services.runtime),
      installCodex: codexInstaller(services.runtime)
    }))
  const commands = makeChatCommands({
    sessionRequest: managed ? (...args) => sessions.agentRequest(...args) : undefined,
    account:
      managed && agents
        ? (binding, chatId) => {
            return agents.assignedAccount(binding, chatId, () => managed.account(binding))
          }
        : undefined,
    tools: agents?.tools,
    attachments: files?.attachments,
    forget: agents?.forget,
    cleanup:
      project &&
      retireUnusedCheckout(project.folderPath, () =>
        sessions.agentRequest(project.id, "navigation", "")
      ),
    activity: branches?.activity,
    runtime: services.runtime,
    bindings,
    recover: chatRecoveryClient(cloud),
    sink: (chatId) => work.sinkFor(chatId, delivery.sinkFor(chatId)),
    withNote: work.withPauseNote,
    saved: () => journal.saved(),
    log
  })
  const sessions = sessionRoutes(
    cloud,
    commands.configure,
    managed && {
      ...managed,
      discover: (url) => managed.discover(url, agents?.inspectClaude),
      prepareArchive: async () => {
        await managed.prepareArchive()
        await uploads.uploaded()
      }
    },
    services.runtime.steer ? commands.deliver : undefined,
    commands.retire,
    managed ? commands : undefined,
    (snapshot) => routes.projectNavigation(snapshot)
  )
  const uploads: ChatUploads = uploadChatEvents({
    journal,
    post: files
      ? withRunnerArtifacts(
          files,
          (id) => bindings.cwdOf(id) ?? project?.folderPath,
          withGeneratedImages(files, sessions.post)
        )
      : sessions.post,
    log
  })
  let state: MachineConnectionState | undefined
  const routes: ManagedRoutes = await options.serve({
    machine,
    dataDir: options.dataDir,
    services,
    project: managed?.project,
    sandboxId: project?.sandboxId,
    notifyChat:
      project &&
      files &&
      chatNotifier({
        projectId: project.id,
        request: sessions.agentRequest,
        save: files.save,
        log
      }),
    cwd: (id) => bindings.cwdOf(id),
    starterOf: starterIn(bindings),
    secretKey: config.secretKey,
    ack: (ids, results) => connection?.ackInboxItems(ids, results),
    refresh: async () => {
      await sessions.refreshNavigation?.()
    },
    state: () => state,
    fleet: fleetCloud,
    serverUrl: config.serverUrl,
    request: managedRequest(endpoints.api, config.apiKey),
    sessions: {
      ...sessions,
      request: async (req, res, url) =>
        (await files?.request(req, res, url)) ||
        (await skillRoutes?.(req, res, url)) ||
        sessions.request(req, res, url)
    }
  })
  const credentialsPath = join(options.dataDir, STANDALONE_CONFIG_FILE)
  const peerKeyPins = await loadPeerKeyPins({ credentialsPath, log })
  const channelHandlers = machineChannelHandlers(routes.baseUrl, log)
  if (machineTools)
    channelHandlers[GATEWAY_CHANNEL_TYPE] = runnerGateway(
      machineTools.invoke,
      routes.answerMachineCall,
      () => connection?.machines(),
      log
    )
  const tunnel = await prepareMachineTunnel({
    credentialsPath,
    deviceId: config.deviceId,
    secretKey: config.secretKey,
    channelHandlers,
    peerKeyPins,
    compressPayload,
    decompressPayload,
    sendAddr: (addr) => connection?.sendTunnelAddr(addr),
    defaultPathPolicy: "auto",
    env: process.env,
    log
  })
  const inbox = chatInbox({
    secretKey: config.secretKey,
    open: keys.open,
    commands,
    ack: (itemId) => connection?.ackInboxItems([itemId]),
    log
  })
  const connected = Promise.withResolvers<void>()
  const ready = Promise.all([connected.promise, options.committed])
  const recovered = ready.then(() => commands.settleLostTurns())
  const appVersion = await runnerVersion(options.dataDir).catch(() => undefined)
  connection = new CloudMachineConnection({
    credentials: {
      serverUrl: config.serverUrl,
      deviceId: config.deviceId,
      publicKey: config.publicKey,
      secretKey: config.secretKey,
      apiKey: config.apiKey
    },
    realtimeUrl: () => endpoints.realtime,
    device: {
      name: device.name,
      os: process.platform,
      ...(managed ? { serverId: config.deviceId, ...(appVersion && { appVersion }) } : {})
    },
    socketFactory: nodeSocketFactory,
    channelHandlers,
    peerKeyPins,
    compressPayload,
    decompressPayload,
    ...(tunnel
      ? {
          tunnelEndpointId: tunnel.endpointId,
          onTunnelConfig: tunnel.onTunnelConfig,
          onPeerDevices: tunnel.onPeerDevices
        }
      : {}),
    onInboxItem: (item) => {
      if (item.kind !== "chat-command") return routes.receive(item)
      void ready.then(() => inbox(item))
    },
    onStateChange: (next) => {
      state = next
      log(`Cloud connection: ${state}`)
      options.onState?.(state)
      if (state === "connected") {
        connected.resolve()
        void routes.connected().catch(() => log("Could not refresh plugin configuration"))
      }
    }
  })
  connection.start()
  if (!options.waitForConnection) connected.resolve()
  await recovered
  const stopWatching = work.watch()
  for (const { chatId, text } of work.endedByPause()) onEvent(chatId, `pause-${randomUUID()}`, text)

  return {
    pauseForUpdate: () => inbox.drain(commands.pauseForUpdate),
    uploaded: uploads.uploaded,
    stop: async () => {
      stopWatching()
      await shell.close()
      await git?.close()
      branches?.close()
      connection.stop()
      await tunnel?.stop()
      services.saveTerminals()
      services.terminals.hangUp()
      await routes.close()
      await agents?.close()
      uploads.close()
      await journal.saved()
      journal.close()
    }
  }
}
