import { hostname } from "node:os"
import { join } from "node:path"

import type { ProviderFactory } from "@codevisor/agent-runtime"
import { GATEWAY_CHANNEL_TYPE } from "@codevisor/api"
import { CloudMachineConnection, type MachineConnectionState } from "@codevisor/cloud-client"
import { machineChannelHandlers } from "@codevisor/cloud-client/node-proxy"
import { nodeSocketFactory } from "@codevisor/cloud-client/node-socket"
import {
  compressPayload,
  decompressPayload,
  loadPeerKeyPins,
  prepareMachineTunnel
} from "@codevisor/cloud-client/node-tunnel"
import { serveMachineRoutes } from "@codevisor/machine-routes"

import { openEventJournal } from "../event-journal.js"
import { makeEventDelivery } from "../runner-events.js"
import type { RunnerHost } from "../runner-host.js"
import { machineServices } from "../runner-process.js"
import { retireAgentCheckout } from "./agent-checkout.js"
import { agentGateway } from "./agent-gateway.js"
import { syncProjectBranch } from "./branch-sync.js"
import { openChatBindings } from "./chat-bindings.js"
import { makeChatCommands } from "./chat-commands.js"
import { chatInbox, runnerKeys } from "./chat-inbox.js"
import { chatRecoveryClient } from "./chat-recovery.js"
import { uploadChatEvents, type ChatUploads } from "./chat-uploads.js"
import { claudeInstaller } from "./claude-install.js"
import { managedProject } from "./managed-project.js"
import { withRunnerArtifacts } from "./runner-artifacts.js"
import { makeRunnerFiles } from "./runner-files.js"
import { runnerGateway } from "./runner-gateway.js"
import { withGeneratedImages } from "./runner-generated-images.js"
import { sessionRoutes } from "./session-routes.js"
import {
  discoverEndpoints,
  readStandaloneConfig,
  STANDALONE_CONFIG_FILE
} from "./standalone-config.js"

export interface StandaloneOptions {
  readonly dataDir: string
  readonly waitForConnection?: boolean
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
  const journal = openEventJournal(join(options.dataDir, "runner-events"))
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
  const branches = project?.repoUrl ? syncProjectBranch(project, cloud, log) : undefined
  const agents =
    project &&
    (await agentGateway({
      request: (id, action, query, body) => sessions.agentRequest(id, action, query, body),
      root: project.folderPath,
      dataDir: options.dataDir,
      install: claudeInstaller(services.runtime)
    }))
  const commands = makeChatCommands({
    account:
      managed && agents
        ? (binding, chatId) => {
            if (binding.harnessId === "claude-code") return agents.account(chatId, binding.cwd)
            return managed.account(binding)
          }
        : undefined,
    tools: agents?.tools,
    attachments: files?.attachments,
    forget: agents?.forget,
    cleanup: project ? (id, cwd) => retireAgentCheckout(project.folderPath, id, cwd) : undefined,
    activity: branches?.activity,
    runtime: services.runtime,
    bindings,
    recover: chatRecoveryClient(cloud),
    sink: delivery.sinkFor,
    saved: () => journal.saved(),
    log
  })
  const sessions = sessionRoutes(
    cloud,
    commands.configure,
    managed && {
      ...managed,
      prepareArchive: async () => {
        await managed.prepareArchive()
        await uploads.uploaded()
      }
    },
    services.runtime.steer ? commands.deliver : undefined,
    commands.retire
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
  const routes = await serveMachineRoutes(
    {
      files: services.files,
      checkouts: services.checkouts,
      terminal: services.terminals,
      sessionCwd: async (sessionId) => bindings.cwdOf(sessionId),
      ownedBranch: async () => undefined
    },
    files
      ? {
          ...sessions,
          request: async (req, res, url) =>
            (await files.request(req, res, url)) || sessions.request(req, res, url)
        }
      : sessions
  )
  let connection: CloudMachineConnection | undefined = undefined
  const credentialsPath = join(options.dataDir, STANDALONE_CONFIG_FILE)
  const peerKeyPins = await loadPeerKeyPins({ credentialsPath, log })
  const channelHandlers = machineChannelHandlers(routes.baseUrl, log)
  if (managed)
    channelHandlers[GATEWAY_CHANNEL_TYPE] = runnerGateway(
      sessions.agentRequest,
      managed.project,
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
  const recovered = connected.promise.then(() => commands.settleLostTurns())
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
      ...(managed ? { serverId: config.deviceId } : {})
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
      void recovered.then(() => inbox(item))
    },
    onStateChange: (state) => {
      log(`Cloud connection: ${state}`)
      options.onState?.(state)
      if (state === "connected") connected.resolve()
    }
  })
  connection.start()
  if (!options.waitForConnection) connected.resolve()
  await recovered

  return {
    pauseForUpdate: () => inbox.drain(commands.pauseForUpdate),
    uploaded: uploads.uploaded,
    stop: async () => {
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
