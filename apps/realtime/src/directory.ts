import { DurableObject } from "cloudflare:workers"

import type { RealtimeBindings } from "./env.js"

export interface InboxOwner {
  readonly userId: string
}

export interface RoutedInbox {
  readonly inboxId: string
  readonly userId: string
}

export interface TunnelPlacement {
  readonly userId: string
  readonly deviceId: string
  readonly kind: string
}

export interface SentryOrganization {
  readonly organizationId: string
}

export type DirectoryValue = Readonly<Record<string, string>>

export class RealtimeDirectory extends DurableObject<RealtimeBindings> {
  record(): DirectoryValue | undefined {
    return this.ctx.storage.kv.get<DirectoryValue>(recordKey)
  }

  claim(value: DirectoryValue): boolean {
    if (this.ctx.storage.kv.get(recordKey) !== undefined) return false

    this.ctx.storage.kv.put(recordKey, value)
    return true
  }

  assign(value: DirectoryValue): void {
    this.ctx.storage.kv.put(recordKey, value)
  }

  async clear(): Promise<void> {
    this.ctx.storage.kv.delete(recordKey)
    await this.#dropIfEmpty()
  }

  async clearIf(expected: Readonly<Record<string, string>>): Promise<void> {
    const current = this.ctx.storage.kv.get(recordKey)
    if (!matches(current, expected)) return

    await this.clear()
  }

  members(): DirectoryValue[] {
    return [...this.ctx.storage.kv.list<DirectoryValue>({ prefix: memberPrefix })].map(
      ([, value]) => value
    )
  }

  addMember(id: string, value: DirectoryValue): void {
    this.ctx.storage.kv.put(`${memberPrefix}${id}`, value)
  }

  async removeMember(id: string): Promise<void> {
    this.ctx.storage.kv.delete(`${memberPrefix}${id}`)
    await this.#dropIfEmpty()
  }

  async #dropIfEmpty(): Promise<void> {
    if ([...this.ctx.storage.kv.list({ limit: 1 })].length === 0) await this.ctx.storage.deleteAll()
  }
}

export const directory = (env: Pick<RealtimeBindings, "REALTIME_DIRECTORY">) => {
  const entry = (name: string) => env.REALTIME_DIRECTORY.getByName(name)
  return {
    inbox: (inboxId: string) => entry(`inbox:${inboxId}`),
    route: (route: string, routeKey: string) => entry(`route:${route}:${routeKey}`),
    endpoint: (endpointId: string) => entry(`endpoint:${endpointId}`),
    sentryInstallation: (uuid: string) => entry(`sentry:${uuid}`)
  }
}

export type Directory = ReturnType<typeof directory>

export const inboxOwner = async (dir: Directory, inboxId: string): Promise<string | undefined> =>
  ownerOf(await dir.inbox(inboxId).record())

export const routedInboxes = async (
  dir: Directory,
  route: string,
  routeKey: string
): Promise<RoutedInbox[]> =>
  (await dir.route(route, routeKey).members()).filter(isRoutedInbox).toSorted(byInboxId)

export const tunnelPlacement = async (
  dir: Directory,
  endpointId: string
): Promise<TunnelPlacement | undefined> => {
  const record = await dir.endpoint(endpointId).record()
  return isTunnelPlacement(record) ? record : undefined
}

export const sentryOrganization = async (
  dir: Directory,
  uuid: string
): Promise<string | undefined> => {
  const record = await dir.sentryInstallation(uuid).record()
  return isSentryOrganization(record) ? record.organizationId : undefined
}

const recordKey = "record"
const memberPrefix = "member:"

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null

const matches = (record: unknown, expected: Readonly<Record<string, string>>): boolean =>
  isObject(record) && Object.entries(expected).every(([field, value]) => record[field] === value)

const ownerOf = (record: unknown): string | undefined =>
  isObject(record) && typeof record.userId === "string" ? record.userId : undefined

const isRoutedInbox = (value: DirectoryValue): value is DirectoryValue & RoutedInbox =>
  isObject(value) && typeof value.inboxId === "string" && typeof value.userId === "string"

const isTunnelPlacement = (value: unknown): value is TunnelPlacement =>
  isObject(value) &&
  typeof value.userId === "string" &&
  typeof value.deviceId === "string" &&
  typeof value.kind === "string"

const isSentryOrganization = (value: unknown): value is SentryOrganization =>
  isObject(value) && typeof value.organizationId === "string"

const byInboxId = (first: RoutedInbox, second: RoutedInbox): number =>
  first.inboxId.localeCompare(second.inboxId)
