import { CloudMachinePresence, decode } from "@codevisor/api"
import { z } from "zod"

import {
  accountPath,
  LOCATION_HINT_HEADER,
  ChatCommandOutcomeBody,
  OAuthDeliveryBody,
  type ChatCommand,
  type ChatCommandOutcome,
  sentryInstallationsPath,
  type LegacyAccount,
  type MachineOrigin,
  type MachineUpdate,
  type OAuthCallbackItem,
  type OAuthDelivery,
  type SentryInstallation
} from "./contract.js"
import type { HubLocationHint } from "./location-hint.js"

export type RealtimeTransport = (request: Request) => Promise<Response>

export interface RealtimeClientOptions {
  readonly baseUrl: string
  readonly transport: RealtimeTransport
  readonly token: () => Promise<string>
}

export interface ForwardedRequest {
  readonly method: string
  readonly query?: string
  readonly body?: string
}

export interface RealtimeAccount {
  readonly listMachines: (mode?: "connected") => Promise<CloudMachinePresence[]>
  readonly updateMachine: (deviceId: string, update: MachineUpdate) => Promise<boolean>
  readonly removeMachine: (deviceId: string) => Promise<boolean>
  readonly recordMachineOrigin: (deviceId: string, origin: MachineOrigin) => Promise<void>
  readonly deliverOAuthCallback: (
    deviceId: string,
    callback: OAuthCallbackItem
  ) => Promise<OAuthDelivery>
  readonly chatChanged: (chatId: string, revision: number) => Promise<void>
  readonly queueChatCommand: (deviceId: string, command: ChatCommand) => Promise<ChatCommandOutcome>
  readonly revokeSessions: (sessionIds: ReadonlyArray<string>) => Promise<void>
  readonly deleteAccount: () => Promise<void>
  readonly importLegacy: (account: LegacyAccount) => Promise<void>
  readonly forward: (path: string, request: ForwardedRequest) => Promise<Response>
}

export class RealtimeError extends Error {
  constructor(
    readonly status: number,
    path: string
  ) {
    super(`realtime ${path} answered ${status}`)
  }
}

export class RealtimeClient {
  constructor(private readonly options: RealtimeClientOptions) {}

  account(userId: string, locationHint?: HubLocationHint): RealtimeAccount {
    const call = (path: string, request: ForwardedRequest) =>
      this.#send(accountPath(userId, path), request, locationHint)
    const json = async <T>(path: string, request: ForwardedRequest, schema: z.ZodType<T>) =>
      schema.parse(await expectOk(path, await call(path, request)).json())
    return {
      listMachines: async (mode) => {
        const query = mode === "connected" ? "?connected=1" : ""
        const body = await json("/machines", { method: "GET", query }, MachinesBody)
        return body.machines.map((machine) => decode(CloudMachinePresence)(machine))
      },
      updateMachine: async (deviceId, update) =>
        (await json(machinePath(deviceId), jsonRequest("PATCH", update), UpdatedBody)).updated,
      removeMachine: async (deviceId) =>
        (await json(machinePath(deviceId), { method: "DELETE" }, RemovedBody)).removed,
      recordMachineOrigin: async (deviceId, origin) => {
        await json(`${machinePath(deviceId)}/origin`, jsonRequest("PUT", origin), OkBody)
      },
      deliverOAuthCallback: async (deviceId, callback) =>
        stripUndefined(
          await json(
            `${machinePath(deviceId)}/oauth-callbacks`,
            jsonRequest("POST", callback),
            OAuthDeliveryBody
          )
        ),
      chatChanged: async (chatId, revision) => {
        await json(
          `/chats/${encodeURIComponent(chatId)}/changed`,
          jsonRequest("POST", { revision }),
          OkBody
        )
      },
      queueChatCommand: async (deviceId, command) =>
        json(
          `${machinePath(deviceId)}/chat-commands`,
          jsonRequest("POST", command),
          ChatCommandOutcomeBody
        ),
      revokeSessions: async (sessionIds) => {
        if (sessionIds.length === 0) return
        await json("/sessions/revoke", jsonRequest("POST", { sessionIds }), OkBody)
      },
      deleteAccount: async () => {
        await json("", { method: "DELETE" }, OkBody)
      },
      importLegacy: async (account) => {
        await json("/import", jsonRequest("POST", account), OkBody)
      },
      forward: call
    }
  }

  async importSentryInstallations(installations: ReadonlyArray<SentryInstallation>): Promise<void> {
    const response = await this.#send(
      sentryInstallationsPath,
      jsonRequest("POST", { installations }),
      undefined
    )
    await expectOk(sentryInstallationsPath, response).body?.cancel()
  }

  async #send(
    path: string,
    request: ForwardedRequest,
    locationHint: HubLocationHint | undefined
  ): Promise<Response> {
    const url = `${this.options.baseUrl}${path}${request.query ?? ""}`
    const headers = new Headers({ authorization: `Bearer ${await this.options.token()}` })
    if (request.body !== undefined) headers.set("content-type", "application/json")
    if (locationHint !== undefined) headers.set(LOCATION_HINT_HEADER, locationHint)
    return this.options.transport(
      new Request(url, { method: request.method, headers, body: request.body ?? null })
    )
  }
}

const machinePath = (deviceId: string): string => `/machines/${encodeURIComponent(deviceId)}`

const jsonRequest = (method: string, body: unknown): ForwardedRequest => ({
  method,
  body: JSON.stringify(body)
})

const expectOk = (path: string, response: Response): Response => {
  if (!response.ok) throw new RealtimeError(response.status, path)
  return response
}

const stripUndefined = (delivery: z.infer<typeof OAuthDeliveryBody>): OAuthDelivery => ({
  outcome: delivery.outcome,
  ...(delivery.machineName === undefined ? {} : { machineName: delivery.machineName }),
  ...(delivery.error === undefined ? {} : { error: delivery.error })
})

const MachinesBody = z.object({ machines: z.array(z.unknown()) })
const UpdatedBody = z.object({ updated: z.boolean() })
const RemovedBody = z.object({ removed: z.boolean() })
const OkBody = z.object({ ok: z.literal(true) })
