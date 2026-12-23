import { hostname } from "node:os"
import { join } from "node:path"

import type { ProviderFactory } from "@codevisor/agent-runtime"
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
import { worktreeSnapshotVersion } from "@codevisor/worktrees"

import { openEventJournal } from "../event-journal.js"
import { makeEventDelivery } from "../runner-events.js"
import type { RunnerHost } from "../runner-host.js"
import { machineServices } from "../runner-process.js"
import { openChatBindings } from "./chat-bindings.js"
import { makeChatCommands } from "./chat-commands.js"
import { chatInbox, runnerKeys } from "./chat-inbox.js"
import { chatRecoveryClient } from "./chat-recovery.js"
import { uploadChatEvents } from "./chat-uploads.js"
import { managedProject } from "./managed-project.js"
import { sessionRoutes } from "./session-routes.js"
import {
  discoverEndpoints,
  readStandaloneConfig,
  STANDALONE_CONFIG_FILE
} from "./standalone-config.js"
import { requestCheckpoint, workCheckpoints } from "./work-checkpoints.js"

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
  const managed = project
    ? managedProject(project, services.runtime, cloud, options.dataDir, device)
    : undefined
  const checkpoints = project
    ? workCheckpoints({
        version: () => worktreeSnapshotVersion(project.folderPath),
        save: () => requestCheckpoint(cloud),
        log
      })
    : undefined
  const commands = makeChatCommands({
    account: managed?.account,
    activity: checkpoints?.activity,
    runtime: services.runtime,
    bindings,
    recover: chatRecoveryClient(cloud),
    sink: delivery.sinkFor,
    log
  })
  const sessions = sessionRoutes(cloud, managed)
  const uploads = uploadChatEvents({
    journal,
    post: sessions.post,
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
    sessions
  )
  let connection: CloudMachineConnection | undefined = undefined
  const credentialsPath = join(options.dataDir, STANDALONE_CONFIG_FILE)
  const peerKeyPins = await loadPeerKeyPins({ credentialsPath, log })
  const channelHandlers = machineChannelHandlers(routes.baseUrl, log)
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
    device: { name: device.name, os: process.platform },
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
      checkpoints?.close()
      connection.stop()
      await tunnel?.stop()
      services.saveTerminals()
      services.terminals.hangUp()
      await routes.close()
      uploads.close()
      await journal.saved()
      journal.close()
    }
  }
}
