import { toBase64Url } from "@codevisor/cloud-crypto"
import type { LegacyInbox } from "@codevisor/cloud-realtime"

import type { Directory } from "./directory.js"

export interface InboxTarget {
  readonly plugin: string
  readonly accountId: string
  readonly ingress: string
}

export type ProvisionOutcome = { readonly id: string } | "too-many"

export const MAX_INBOXES_PER_USER = 1_000

export class HubInboxRegistry {
  #serial: Promise<unknown> = Promise.resolve()

  constructor(
    private readonly sql: SqlStorage,
    private readonly dir: Directory
  ) {}

  find(target: InboxTarget): string | undefined {
    return this.sql
      .exec<IdRow>(inboxSql.byTarget, target.plugin, target.accountId, target.ingress)
      .toArray()[0]?.inbox_id
  }

  has(inboxId: string): boolean {
    return this.sql.exec<IdRow>(inboxSql.byId, inboxId).toArray().length > 0
  }

  provision(userId: string, target: InboxTarget, now: number): Promise<ProvisionOutcome> {
    return this.#exclusive(async () => {
      const existing = this.find(target)
      if (existing !== undefined) return { id: existing }
      if (this.#count() >= MAX_INBOXES_PER_USER) return "too-many"

      const id = newInboxId()
      await this.dir.inbox(id).assign({ userId })
      this.sql.exec(inboxSql.insert, id, target.plugin, target.accountId, target.ingress, now)
      return { id }
    })
  }

  route(userId: string, inboxId: string, route: string, keys: ReadonlyArray<string>) {
    return this.#exclusive(async () => {
      if (!this.has(inboxId)) return false

      const change = routeChange(this.#routeKeys(inboxId, route), keys)
      await this.#applyRouteChange(userId, inboxId, route, change)
      this.sql.exec(routeSql.deleteRoute, inboxId, route)
      for (const key of new Set(keys)) this.sql.exec(routeSql.insert, inboxId, route, key)
      return true
    })
  }

  delete(inboxId: string): Promise<boolean> {
    return this.#exclusive(async () => {
      if (!this.has(inboxId)) return false

      await this.#forgetInDirectory(inboxId)
      this.sql.exec(routeSql.deleteInbox, inboxId)
      this.sql.exec(inboxSql.delete, inboxId)
      return true
    })
  }

  importLegacy(userId: string, inboxes: ReadonlyArray<LegacyInbox>): Promise<void> {
    return this.#exclusive(async () => {
      await Promise.all(inboxes.map((inbox) => this.#importOne(userId, inbox)))
    })
  }

  forgetAll(): Promise<void> {
    return this.#exclusive(async () => {
      const ids = this.sql.exec<IdRow>(inboxSql.allIds).toArray()
      await Promise.all(ids.map((row) => this.#forgetInDirectory(row.inbox_id)))
    })
  }

  async #importOne(userId: string, inbox: LegacyInbox): Promise<void> {
    if (this.has(inbox.id) || this.find(inbox) !== undefined) return

    await this.dir.inbox(inbox.id).assign({ userId })
    for (const [route, keys] of Object.entries(inbox.routes)) {
      await this.#applyRouteChange(userId, inbox.id, route, { added: [...keys], removed: [] })
    }
    this.sql.exec(
      inboxSql.insert,
      inbox.id,
      inbox.plugin,
      inbox.accountId,
      inbox.ingress,
      inbox.createdAt
    )
    for (const [route, keys] of Object.entries(inbox.routes)) {
      for (const key of new Set(keys)) this.sql.exec(routeSql.insert, inbox.id, route, key)
    }
  }

  async #applyRouteChange(userId: string, inboxId: string, route: string, change: RouteChange) {
    await Promise.all([
      ...change.removed.map((key) => this.dir.route(route, key).removeMember(inboxId)),
      ...change.added.map((key) =>
        this.dir.route(route, key).addMember(inboxId, { inboxId, userId })
      )
    ])
  }

  async #forgetInDirectory(inboxId: string): Promise<void> {
    const routed = this.sql.exec<RouteKeyRow>(routeSql.byInbox, inboxId).toArray()
    await Promise.all(
      routed.map((row) => this.dir.route(row.route, row.route_key).removeMember(inboxId))
    )
    await this.dir.inbox(inboxId).clear()
  }

  #routeKeys(inboxId: string, route: string): string[] {
    return this.sql
      .exec<RouteKeyRow>(routeSql.byRoute, inboxId, route)
      .toArray()
      .map((row) => row.route_key)
  }

  #count(): number {
    return this.sql.exec<CountRow>(inboxSql.count).one().total
  }

  #exclusive<T>(task: () => Promise<T>): Promise<T> {
    const run = this.#serial.then(task, task)
    this.#serial = run.catch(() => undefined)
    return run
  }
}

interface RouteChange {
  readonly added: ReadonlyArray<string>
  readonly removed: ReadonlyArray<string>
}

const routeChange = (current: ReadonlyArray<string>, next: ReadonlyArray<string>): RouteChange => {
  const wanted = new Set(next)
  const existing = new Set(current)
  return {
    added: [...wanted].filter((key) => !existing.has(key)),
    removed: [...existing].filter((key) => !wanted.has(key))
  }
}

const inboxIdBytes = 16

const newInboxId = (): string => toBase64Url(crypto.getRandomValues(new Uint8Array(inboxIdBytes)))

interface IdRow extends Record<string, SqlStorageValue> {
  inbox_id: string
}

interface RouteKeyRow extends Record<string, SqlStorageValue> {
  route: string
  route_key: string
}

interface CountRow extends Record<string, SqlStorageValue> {
  total: number
}

const inboxSql = {
  byTarget: "SELECT inbox_id FROM inboxes WHERE plugin = ? AND account_id = ? AND ingress = ?",
  byId: "SELECT inbox_id FROM inboxes WHERE inbox_id = ?",
  allIds: "SELECT inbox_id FROM inboxes",
  count: "SELECT COUNT(*) AS total FROM inboxes",
  insert: `INSERT INTO inboxes (inbox_id, plugin, account_id, ingress, created_at)
     VALUES (?, ?, ?, ?, ?)`,
  delete: "DELETE FROM inboxes WHERE inbox_id = ?"
}

const routeSql = {
  byRoute: "SELECT route, route_key FROM inbox_route_keys WHERE inbox_id = ? AND route = ?",
  byInbox: "SELECT route, route_key FROM inbox_route_keys WHERE inbox_id = ?",
  insert: `INSERT INTO inbox_route_keys (inbox_id, route, route_key) VALUES (?, ?, ?)
     ON CONFLICT DO NOTHING`,
  deleteRoute: "DELETE FROM inbox_route_keys WHERE inbox_id = ? AND route = ?",
  deleteInbox: "DELETE FROM inbox_route_keys WHERE inbox_id = ?"
}
