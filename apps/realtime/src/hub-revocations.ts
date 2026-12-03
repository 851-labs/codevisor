import { CONNECT_TICKET_LIFETIME_MS } from "@codevisor/cloud-realtime"

import type { SocketAttachment } from "./hub-schema.js"

export type ConnectionKind = SocketAttachment["kind"]

export interface ConnectingCredential {
  readonly kind: ConnectionKind
  readonly deviceId?: string | undefined
  readonly sessionId?: string | undefined
  readonly issuedAtMs: number
}

export class HubRevocations {
  constructor(private readonly sql: SqlStorage) {}

  revokeSession(sessionId: string, now: number): void {
    this.sql.exec(revocationSql.upsert, sessionSubject(sessionId), now)
  }

  revokeDevice(deviceId: string, now: number): void {
    this.sql.exec(revocationSql.upsert, deviceSubject(deviceId), now)
  }

  refuses(credential: ConnectingCredential): boolean {
    const revokedAt = this.#revokedAt(subjectOf(credential))
    if (revokedAt === undefined) return false

    return credential.kind !== "machine" || revokedAt >= credential.issuedAtMs
  }

  refusesSocket(attachment: SocketAttachment): boolean {
    return this.refuses({
      kind: attachment.kind,
      deviceId: attachment.deviceId,
      sessionId: attachment.sessionId,
      issuedAtMs: attachment.issuedAtMs ?? 0
    })
  }

  sweep(now: number): void {
    this.sql.exec(revocationSql.deleteBefore, now - retentionMs)
  }

  nextExpiry(): number | undefined {
    const oldest = this.sql.exec<OldestRow>(revocationSql.oldest).one().oldest
    return oldest === null ? undefined : oldest + retentionMs
  }

  #revokedAt(subject: string | undefined): number | undefined {
    if (subject === undefined) return undefined

    return this.sql.exec<RevocationRow>(revocationSql.bySubject, subject).toArray()[0]?.revoked_at
  }
}

const retentionMs = CONNECT_TICKET_LIFETIME_MS + 60 * 1000

const sessionSubject = (sessionId: string): string => `session:${sessionId}`

const deviceSubject = (deviceId: string): string => `device:${deviceId}`

const subjectOf = (credential: ConnectingCredential): string | undefined => {
  if (credential.kind === "machine") {
    return credential.deviceId === undefined ? undefined : deviceSubject(credential.deviceId)
  }
  return credential.sessionId === undefined ? undefined : sessionSubject(credential.sessionId)
}

interface RevocationRow extends Record<string, SqlStorageValue> {
  revoked_at: number
}

interface OldestRow extends Record<string, SqlStorageValue> {
  oldest: number | null
}

const revocationSql = {
  upsert: `INSERT INTO revocations (subject, revoked_at) VALUES (?, ?)
     ON CONFLICT(subject) DO UPDATE SET revoked_at = MAX(revoked_at, excluded.revoked_at)`,
  bySubject: "SELECT revoked_at FROM revocations WHERE subject = ?",
  deleteBefore: "DELETE FROM revocations WHERE revoked_at < ?",
  oldest: "SELECT MIN(revoked_at) AS oldest FROM revocations"
}
