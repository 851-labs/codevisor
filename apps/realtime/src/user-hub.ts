import {
  CLOUD_PROTOCOL_VERSION,
  CONNECTED_AGENTS_FEATURE,
  type CloudRoleStatus,
  type CredentialCommand,
  decodeAppToHub,
  decodeMachineToHub,
  encodeCloudFrame,
  type HubToApp,
  type HubToMachine,
  MACHINE_PEERS_FEATURE,
  type MachineHello,
  type CloudMachinePresence
} from "@codevisor/api"
import type { ChatCommand, LegacyAccount, MachineOrigin } from "@codevisor/cloud-realtime"
import { DurableObject } from "cloudflare:workers"

import { deleteHubAccount, storeCredentialCommand } from "./credential-storage.js"
import { directory } from "./directory.js"
import type { RealtimeBindings } from "./env.js"
import { acceptHubSocket, sessionTag } from "./hub-accept.js"
import { appHelloTunnel, claimsGrantedDevice } from "./hub-app-hello.js"
import { deliverToMachine, deliverToPeer, type HubDeliveryPort } from "./hub-delivery.js"
import { recordDeparture } from "./hub-departure.js"
import { HubTunnelEndpoints, type EndpointRegistration } from "./hub-endpoints.js"
import { HubInbox, type IngestOutcome, type SubscribeOutcome } from "./hub-inbox.js"
import { HubInboxRegistry, type InboxTarget, type ProvisionOutcome } from "./hub-inboxes.js"
import { HubMetrics } from "./hub-metrics.js"
import { migrateHubStorage } from "./hub-migrations.js"
import { abandonSession, type HubNoticesPort } from "./hub-notices.js"
import {
  listHubMachines,
  recordMachineOrigin,
  registerMachine,
  removeHubMachine,
  updateHubMachine,
  type MachineUpdate
} from "./hub-registry.js"
import { HubRevocations } from "./hub-revocations.js"
import { HubRoles, isRoleFrame } from "./hub-roles.js"
import { machinePresence, machineRow, type SocketAttachment } from "./hub-schema.js"
import { HubSockets } from "./hub-sockets.js"
import { supersedeStale } from "./hub-supersede.js"
import { hubTunnel } from "./hub-tunnel-events.js"
import {
  adoptAppIdentity,
  answerPing,
  appWelcome,
  completeHello,
  machineWelcome
} from "./hub-welcome.js"
import { inboxAck, type InboxRequest, type OAuthCallbackItem } from "./inbox-frames.js"
import { admitRelayMessage } from "./relay-admission.js"
import { routeAppRelay, routeMachineRelay, type RelayHubPort } from "./relay-routing.js"
import { DEFAULT_RESUME_GRACE_MS, ResumeSessions } from "./resume-sessions.js"

export { CLOSE_SUPERSEDED } from "./hub-supersede.js"
export {
  HUB_DEVICE_ID_HEADER,
  HUB_ISSUED_AT_HEADER,
  HUB_KIND_HEADER,
  HUB_SESSION_HEADER
} from "./hub-accept.js"

export const CLOSE_INVALID_FRAME = 4000
export const CLOSE_UNSUPPORTED_PROTOCOL = 4200
export const CLOSE_REVOKED = 4201
export const CLOSE_DELIVERY_FAILED = 4004

const MAX_FRAME_LENGTH = 64 * 1024
const APP_UPDATE_HINT = "update Codevisor to use this relay"
const MACHINE_UPDATE_HINT = "update the Codevisor server to use this relay"

type MachineHelloFrame = typeof MachineHello.Type
type MachineTunnelScope = ReturnType<typeof hubTunnel.machineScope>

export class UserHub extends DurableObject<RealtimeBindings> {
  #accountDeleted = false
  readonly #resume: ResumeSessions
  readonly #net: HubSockets
  readonly #inbox: HubInbox
  readonly #roles: HubRoles
  readonly #registry: HubInboxRegistry
  readonly #endpoints: HubTunnelEndpoints
  readonly #revocations: HubRevocations
  readonly #metrics = new HubMetrics()

  constructor(ctx: DurableObjectState, env: RealtimeBindings) {
    super(ctx, env)
    this.#net = new HubSockets(ctx)
    this.#inbox = new HubInbox(ctx.storage.sql, this.#net, env)
    this.#roles = new HubRoles(ctx.storage.sql, this.#net, (next) => this.#ensureAlarm(next))
    this.#registry = new HubInboxRegistry(ctx.storage.sql, directory(env))
    this.#endpoints = new HubTunnelEndpoints(ctx.storage.sql, directory(env))
    this.#revocations = new HubRevocations(ctx.storage.sql)
    this.#resume = new ResumeSessions(
      ctx.storage.sql,
      Number(env.RESUME_GRACE_MS ?? "") || DEFAULT_RESUME_GRACE_MS
    )
    void ctx
      .blockConcurrencyWhile(async () => {
        this.#accountDeleted = (await ctx.storage.get<boolean>("account_deleted")) === true
        migrateHubStorage(ctx.storage)
      })
      .catch((cause: unknown) => console.error("hub storage setup failed", cause))
    ctx.setWebSocketAutoResponse(
      new WebSocketRequestResponsePair(
        encodeCloudFrame({ t: "ping" }),
        encodeCloudFrame({ t: "pong" })
      )
    )
  }

  async deleteAccount(): Promise<void> {
    this.#accountDeleted = true
    await Promise.all([this.#registry.forgetAll(), this.#endpoints.forgetAll()])
    await deleteHubAccount(this.ctx, CLOSE_REVOKED)
  }

  async revokeSessions(sessionIds: ReadonlyArray<string>): Promise<void> {
    const now = Date.now()
    for (const sessionId of sessionIds) {
      this.#revocations.revokeSession(sessionId, now)
      for (const socket of this.ctx.getWebSockets(sessionTag(sessionId))) {
        socket.close(CLOSE_REVOKED, "signed out")
      }
    }
    await this.#ensureAlarm(this.#revocations.nextExpiry() ?? now)
  }

  async registerTunnelEndpoint(registration: EndpointRegistration): Promise<void> {
    if (this.#accountDeleted) return
    await this.#endpoints.register(registration)
  }

  async importLegacy(userId: string, account: LegacyAccount): Promise<void> {
    if (this.#accountDeleted) return
    await this.#registry.importLegacy(userId, account.inboxes)
    await this.#endpoints.importLegacy(userId, account.tunnelEndpoints)
  }

  listMachines(mode?: "connected"): CloudMachinePresence[] {
    return listHubMachines(this.#notices(), mode)
  }

  async removeMachine(deviceId: string): Promise<boolean> {
    this.#revocations.revokeDevice(deviceId, Date.now())
    this.#inbox.forgetDevice(deviceId)
    this.#roles.forget(deviceId, Date.now())
    const removed = removeHubMachine(this.#notices(), deviceId, CLOSE_REVOKED)
    await this.#endpoints.forget(deviceId)
    await this.#ensureAlarm(this.#revocations.nextExpiry() ?? Date.now())
    return removed
  }

  updateMachine(deviceId: string, update: MachineUpdate): boolean {
    return updateHubMachine(this.#notices(), deviceId, update)
  }

  recordMachineOrigin(deviceId: string, origin: MachineOrigin): void {
    recordMachineOrigin(this.ctx.storage.sql, deviceId, origin.addedBy, origin.ephemeralProvider)
  }

  credentialCommand(id: string, owner: string, command: CredentialCommand) {
    return storeCredentialCommand(this.ctx.storage, this.#accountDeleted, id, owner, command)
  }

  roleStatus(): CloudRoleStatus[] {
    return this.#roles.status(Date.now())
  }

  provisionInbox(userId: string, target: InboxTarget): Promise<ProvisionOutcome> {
    return this.#registry.provision(userId, target, Date.now())
  }

  hasInbox(inboxId: string): boolean {
    return this.#registry.has(inboxId)
  }

  findInbox(target: InboxTarget): string | undefined {
    return this.#registry.find(target)
  }

  routeInbox(userId: string, inboxId: string, route: string, keys: string[]): Promise<boolean> {
    return this.#registry.route(userId, inboxId, route, keys)
  }

  subscribeInbox(inboxId: string, deviceId: string): SubscribeOutcome {
    if (!this.#registry.has(inboxId)) return "unknown-inbox"
    return this.#inbox.subscribe(inboxId, deviceId)
  }

  unsubscribeInbox(inboxId: string, deviceId: string): boolean {
    if (!this.#registry.has(inboxId)) return false
    this.#inbox.unsubscribe(inboxId, deviceId)
    return true
  }

  async deleteInbox(inboxId: string): Promise<boolean> {
    if (!(await this.#registry.delete(inboxId))) return false
    this.#inbox.revoke(inboxId)
    return true
  }

  async ingestInbox(inboxId: string, request: InboxRequest): Promise<IngestOutcome> {
    if (!this.#registry.has(inboxId)) return "unknown-inbox"
    return this.#afterInboxChange(this.#inbox.ingest(inboxId, request, Date.now()))
  }

  async queueChatCommand(deviceId: string, command: ChatCommand) {
    return this.#afterInboxChange(this.#inbox.queueChatCommand(deviceId, command, Date.now()))
  }

  chatChanged(chatId: string, revision: number): void {
    this.#net.broadcastToApps({ t: "chat-changed", chatId, revision })
  }

  async deliverOAuthCallback(deviceId: string, callback: OAuthCallbackItem) {
    const queued = this.#inbox.deliverOAuth(deviceId, callback, Date.now())
    return this.#inbox.confirmed(await this.#afterInboxChange(queued))
  }

  override async fetch(request: Request): Promise<Response> {
    if (this.#accountDeleted) return new Response("Account deleted", { status: 401 })
    return acceptHubSocket(this.ctx, this.#revocations, request)
  }

  override async webSocketMessage(socket: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (this.#accountDeleted) return
    const attachment = this.#net.attachment(socket)
    if (attachment === undefined) {
      socket.close(CLOSE_INVALID_FRAME, "missing attachment")
      return
    }
    if (typeof message !== "string") {
      const envelopes = admitRelayMessage(message, attachment.helloDone)
      if (typeof envelopes === "string") {
        this.#net.error(socket, "invalid-frame", envelopes)
        return
      }
      this.#metrics.countRelay(attachment.connectionId, message.byteLength)
      if (attachment.kind === "machine") {
        routeMachineRelay(this.#relayPort(), socket, attachment, envelopes)
      } else {
        routeAppRelay(this.#relayPort(), socket, attachment, envelopes)
      }
      return
    }
    if (message.length > MAX_FRAME_LENGTH) {
      this.#net.error(socket, "invalid-frame", "control frames must stay under the size limit")
      return
    }
    try {
      if (attachment.kind === "machine") await this.#onMachineFrame(socket, attachment, message)
      else await this.#onAppFrame(socket, attachment, message)
    } catch {
      this.#net.error(socket, "invalid-frame", "frame failed to decode")
    }
  }

  override async webSocketClose(socket: WebSocket): Promise<void> {
    this.#onGone(socket)
  }

  override async webSocketError(socket: WebSocket): Promise<void> {
    this.#onGone(socket)
  }

  async #onAppFrame(
    socket: WebSocket,
    attachment: SocketAttachment,
    message: string
  ): Promise<void> {
    const frame = decodeAppToHub(message)
    if (frame.t === "ping") return answerPing(socket)
    if (frame.t !== "hello") return
    if (this.#revocations.refusesSocket(attachment)) return socket.close(CLOSE_REVOKED, "revoked")
    if (this.#rejectsProtocol(socket, frame.protocol, APP_UPDATE_HINT)) return
    if (!claimsGrantedDevice(attachment, frame)) return socket.close(CLOSE_INVALID_FRAME, "device")
    const { token, resumed } = await this.#adoptSession(attachment, attachment.kind, frame)
    if (this.#accountDeleted) return

    adoptAppIdentity(attachment, frame)
    const tunnel = appHelloTunnel(this.ctx.storage.sql, this.#net, this.env, attachment, frame)
    supersedeStale(
      this.#net,
      this.#net.byConnectionId(attachment.connectionId),
      socket,
      "superseded by a resumed connection"
    )
    completeHello(socket, attachment)
    const welcome = appWelcome(
      attachment.connectionId,
      this.listMachines(),
      { token, resumed },
      tunnel
    )
    if (!this.#deliverWelcome(socket, welcome)) return

    if (resumed) this.#replayBuffers(socket, attachment.connectionId)
  }

  async #onMachineFrame(
    socket: WebSocket,
    attachment: SocketAttachment,
    message: string
  ): Promise<void> {
    const acked = inboxAck(message)
    if (acked !== undefined) return this.#inbox.acknowledge(attachment.deviceId!, acked)
    const frame = decodeMachineToHub(message)
    if (frame.t === "ping") return answerPing(socket)
    if (isRoleFrame(frame)) return this.#roles.handle(socket, attachment, frame, Date.now())
    if (frame.t === "tunnel-addr") {
      return hubTunnel.addr(this.ctx.storage.sql, this.#net, attachment, frame.tunnel)
    }
    if (frame.t !== "hello") return
    if (this.#revocations.refusesSocket(attachment)) return socket.close(CLOSE_REVOKED, "revoked")
    if (this.#rejectsProtocol(socket, frame.protocol, MACHINE_UPDATE_HINT)) return
    const deviceId = attachment.deviceId!
    const { token, resumed, hadGrace } = await this.#adoptSession(attachment, "machine", frame)
    if (this.#accountDeleted) return

    const scope = this.#registerMachineConnection(attachment, deviceId, frame)
    supersedeStale(
      this.#net,
      this.#net.machine(deviceId),
      socket,
      "superseded by a newer connection"
    )
    completeHello(socket, attachment)
    const machines = attachment.peerAware ? this.listMachines() : undefined
    const welcome = machineWelcome(
      attachment.connectionId,
      machines,
      { token, resumed },
      scope.welcome
    )
    if (!this.#deliverWelcome(socket, welcome)) return

    hubTunnel.sendPeerDevices(this.ctx.storage.sql, this.#net, socket)
    if (resumed) this.#replayBuffers(socket, attachment.connectionId)
    else this.#announceFreshMachine(deviceId, attachment)
    if (!resumed || !hadGrace) this.#announcePresent(deviceId)
    this.#inbox.flush(socket, deviceId)
  }

  #rejectsProtocol(socket: WebSocket, protocol: number, updateHint: string): boolean {
    if (protocol === CLOUD_PROTOCOL_VERSION) return false
    this.#net.error(socket, "unsupported-protocol", updateHint)
    socket.close(CLOSE_UNSUPPORTED_PROTOCOL, "unsupported protocol")
    return true
  }

  #registerMachineConnection(
    attachment: SocketAttachment,
    deviceId: string,
    frame: MachineHelloFrame
  ): MachineTunnelScope {
    attachment.peerAware = frame.features?.includes(MACHINE_PEERS_FEATURE) === true
    const connectedAgents = frame.features?.includes(CONNECTED_AGENTS_FEATURE) === true
    const scope = hubTunnel.machineScope(this.env, frame.device)
    const sql = this.ctx.storage.sql
    attachment.machineGeneration = registerMachine(sql, deviceId, scope.device, {
      peerAware: attachment.peerAware,
      connectedAgents
    })
    attachment.tunnel = scope.tunnelMachine
    attachment.publicKey = frame.device.publicKey
    return scope
  }

  #deliverWelcome(socket: WebSocket, welcome: HubToApp | HubToMachine): boolean {
    if (this.#net.send(socket, encodeCloudFrame(welcome))) return true
    this.#retireUndeliverable(socket)
    return false
  }

  #announceFreshMachine(deviceId: string, attachment: SocketAttachment): void {
    for (const connectionId of this.#resume.deleteForMachineDevice(
      deviceId,
      attachment.connectionId
    )) {
      this.#net.broadcastToPeerMachines({ t: "peer-gone", peerId: connectionId })
    }
    this.#net.broadcastMachineNotice({ t: "machine-reset", machineId: deviceId })
  }

  #announcePresent(deviceId: string): void {
    const row = machineRow(this.ctx.storage.sql, deviceId)
    if (row !== undefined)
      this.#net.broadcastMachineNotice({ t: "presence", machine: machinePresence(row, true) })
  }

  async #adoptSession(
    attachment: SocketAttachment,
    kind: SocketAttachment["kind"],
    frame: { device: { deviceId: string; publicKey: string }; resume?: string | undefined }
  ): Promise<{ token: string; resumed: boolean; hadGrace?: boolean }> {
    const adopted = await this.#resume.adoptOrRegister(
      attachment.connectionId,
      kind,
      frame.device,
      frame.resume
    )
    if (this.#accountDeleted) {
      this.#resume.delete(adopted.connectionId)
      return adopted
    }
    attachment.connectionId = adopted.connectionId
    this.#metrics.hello(kind, adopted.resumed, frame.resume !== undefined)
    return adopted
  }

  #replayBuffers(socket: WebSocket, connectionId: string): void {
    let replayed = 0
    for (const message of this.#resume.drainBuffers(connectionId)) {
      if (!this.#net.send(socket, message)) break
      replayed += 1
    }
    this.#metrics.replayed(connectionId, replayed)
  }

  #notices(): HubNoticesPort {
    return { net: this.#net, resume: this.#resume, sql: this.ctx.storage.sql }
  }

  #relayPort(): RelayHubPort {
    return {
      isKnownMachine: (machineId) => machineRow(this.ctx.storage.sql, machineId) !== undefined,
      acceptsMachinePeers: (machineId) =>
        machineRow(this.ctx.storage.sql, machineId)?.peer_aware === 1,
      acceptsConnectedAgents: (machineId) =>
        machineRow(this.ctx.storage.sql, machineId)?.connected_agents === 1,
      deliverToMachine: (machineId, message) =>
        deliverToMachine(this.#deliveryPort(), machineId, message),
      deliverToPeer: (peerId, message) => deliverToPeer(this.#deliveryPort(), peerId, message),
      send: (socket, message) => this.#net.send(socket, message),
      error: (socket, code, message, context) => this.#net.error(socket, code, message, context)
    }
  }

  #deliveryPort(): HubDeliveryPort {
    return { ...this.#notices(), retire: (socket) => this.#retireUndeliverable(socket) }
  }

  #retireUndeliverable(socket: WebSocket): void {
    this.#onGone(socket)
    if (socket.readyState !== WebSocket.CLOSED) {
      socket.close(CLOSE_DELIVERY_FAILED, "relay delivery failed")
    }
  }

  #onGone(socket: WebSocket): void {
    if (this.#accountDeleted) return
    recordDeparture(
      {
        ...this.#notices(),
        roles: this.#roles,
        metrics: this.#metrics,
        ensureAlarm: (deadline) => this.#ensureAlarm(deadline)
      },
      socket
    )
  }

  override async alarm(): Promise<void> {
    const now = Date.now()
    for (const session of this.#resume.expired(now)) {
      this.#metrics.resumeExpired(session)
      abandonSession(this.#notices(), session)
    }
    this.#inbox.sweep(now)
    this.#roles.sweep(now)
    this.#revocations.sweep(now)
    const next = [
      this.#resume.nextExpiry(),
      this.#inbox.nextExpiry(),
      this.#roles.nextCheck(now),
      this.#revocations.nextExpiry()
    ].reduce(earliest)
    if (next !== undefined) await this.ctx.storage.setAlarm(Math.max(next, now + 250))
  }

  async #afterInboxChange<T>(result: T): Promise<T> {
    const next = this.#inbox.nextExpiry()
    if (next !== undefined) await this.#ensureAlarm(next)
    return result
  }

  async #ensureAlarm(deadline: number): Promise<void> {
    const current = await this.ctx.storage.getAlarm()
    if (current === null || current > deadline) await this.ctx.storage.setAlarm(deadline)
  }
}

const earliest = (first: number | undefined, second: number | undefined): number | undefined => {
  if (first === undefined) return second
  if (second === undefined) return first
  return Math.min(first, second)
}
