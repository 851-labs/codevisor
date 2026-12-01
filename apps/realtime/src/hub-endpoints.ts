import type { LegacyTunnelEndpoint } from "@codevisor/cloud-realtime"

import type { Directory } from "./directory.js"
import { isEndpointId } from "./hub-tunnel.js"

export interface EndpointRegistration {
  readonly userId: string
  readonly deviceId: string
  readonly kind: string
  readonly endpointId: string
}

export class HubTunnelEndpoints {
  constructor(
    private readonly sql: SqlStorage,
    private readonly dir: Directory
  ) {}

  async register(registration: EndpointRegistration): Promise<void> {
    const endpointId = registration.endpointId.toLowerCase()
    if (!isEndpointId(endpointId)) return

    const previous = this.#stored(registration.deviceId)
    if (previous !== undefined && previous.endpoint_id !== endpointId) {
      await this.#release(previous)
    }
    const { userId, deviceId, kind } = registration
    await this.dir.endpoint(endpointId).assign({ userId, deviceId, kind })
    this.sql.exec(endpointSql.upsert, deviceId, endpointId, kind, userId)
  }

  async importLegacy(userId: string, endpoints: ReadonlyArray<LegacyTunnelEndpoint>) {
    const unknown = endpoints.filter((endpoint) => this.#stored(endpoint.deviceId) === undefined)
    await Promise.all(unknown.map((endpoint) => this.register({ userId, ...endpoint })))
  }

  async forget(deviceId: string): Promise<void> {
    const stored = this.#stored(deviceId)
    if (stored === undefined) return

    await this.#release(stored)
    this.sql.exec(endpointSql.delete, deviceId)
  }

  async forgetAll(): Promise<void> {
    const rows = this.sql.exec<EndpointRow>(endpointSql.all).toArray()
    await Promise.all(rows.map((row) => this.#release(row)))
  }

  async #release(row: EndpointRow): Promise<void> {
    await this.dir
      .endpoint(row.endpoint_id)
      .clearIf({ userId: row.user_id, deviceId: row.device_id })
  }

  #stored(deviceId: string): EndpointRow | undefined {
    return this.sql.exec<EndpointRow>(endpointSql.byDevice, deviceId).toArray()[0]
  }
}

interface EndpointRow extends Record<string, SqlStorageValue> {
  device_id: string
  endpoint_id: string
  kind: string
  user_id: string
}

const endpointSql = {
  byDevice: "SELECT * FROM tunnel_endpoints WHERE device_id = ?",
  all: "SELECT * FROM tunnel_endpoints",
  upsert: `INSERT INTO tunnel_endpoints (device_id, endpoint_id, kind, user_id) VALUES (?, ?, ?, ?)
     ON CONFLICT(device_id) DO UPDATE SET
       endpoint_id = excluded.endpoint_id, kind = excluded.kind, user_id = excluded.user_id`,
  delete: "DELETE FROM tunnel_endpoints WHERE device_id = ?"
}
