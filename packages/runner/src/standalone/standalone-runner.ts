import { hostname } from "node:os"
import { join } from "node:path"

import type { ProviderFactory } from "@codevisor/agent-runtime"
import { CloudMachineConnection, type MachineConnectionState } from "@codevisor/cloud-client"
import { machineChannelHandlers } from "@codevisor/cloud-client/node-proxy"
import { nodeSocketFactory } from "@codevisor/cloud-client/node-socket"
import { chatCipher, fromBase64Url } from "@codevisor/cloud-crypto/chat-cipher"
import { serveMachineRoutes } from "@codevisor/machine-routes"

import { openEventJournal } from "../event-journal.js"
import { makeEventDelivery } from "../runner-events.js"
import type { RunnerHost } from "../runner-host.js"
import { machineServices } from "../runner-process.js"
import { openChatBindings } from "./chat-bindings.js"
import { makeChatCommands } from "./chat-commands.js"
import { chatInbox } from "./chat-inbox.js"
import { chatUploadClient } from "./chat-upload-client.js"
import { uploadChatEvents } from "./chat-uploads.js"
import { discoverEndpoints, readStandaloneConfig } from "./standalone-config.js"

export interface StandaloneOptions {
  readonly dataDir: string
  readonly providerFactories?: ReadonlyArray<ProviderFactory>
  readonly log?: (line: string) => void
  readonly onState?: (state: MachineConnectionState) => void
}

export interface StandaloneRunner {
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
  const endpoints = await discoverEndpoints(config.serverUrl)
  const cipher = await chatCipher(fromBase64Url(config.chatKey))
  const journal = openEventJournal(join(options.dataDir, "runner-events"))
  const delivery = makeEventDelivery(journal)
  const services = machineServices(standaloneHost, options.dataDir, options.providerFactories)
  const bindings = openChatBindings(options.dataDir)
  const commands = makeChatCommands({
    runtime: services.runtime,
    bindings,
    sink: delivery.sinkFor,
    log
  })
  await commands.settleLostTurns()
  const uploads = uploadChatEvents({
    journal,
    post: chatUploadClient({
      api: () => endpoints.api,
      apiKey: config.apiKey,
      chatKey: config.chatKey
    }),
    log
  })
  const routes = await serveMachineRoutes({
    files: services.files,
    checkouts: services.checkouts,
    terminal: services.terminals,
    sessionCwd: async (sessionId) => bindings.cwdOf(sessionId),
    ownedBranch: async () => undefined
  })
  let connection: CloudMachineConnection | undefined = undefined
  connection = new CloudMachineConnection({
    credentials: {
      serverUrl: config.serverUrl,
      deviceId: config.deviceId,
      publicKey: config.publicKey,
      secretKey: config.secretKey,
      apiKey: config.apiKey
    },
    realtimeUrl: () => endpoints.realtime,
    device: { name: config.name === "" ? hostname() : config.name, os: process.platform },
    socketFactory: nodeSocketFactory,
    channelHandlers: machineChannelHandlers(routes.baseUrl, log),
    onInboxItem: chatInbox({
      secretKey: config.secretKey,
      cipher,
      commands,
      ack: (itemId) => connection?.ackInboxItems([itemId]),
      log
    }),
    onStateChange: (state) => {
      log(`Cloud connection: ${state}`)
      options.onState?.(state)
    }
  })
  connection.start()

  return {
    uploaded: uploads.uploaded,
    stop: async () => {
      connection.stop()
      services.saveTerminals()
      services.terminals.hangUp()
      await routes.close()
      uploads.close()
      await journal.saved()
      journal.close()
    }
  }
}
