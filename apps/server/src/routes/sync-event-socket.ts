import { setImmediate } from "node:timers/promises"

import type { CodevisorDatabaseService } from "@codevisor/db"
export interface SyncEventSink {
  readonly bufferedAmount: number
  send(data: string): void
  close(code?: number, reason?: string): void
  on(event: "close", listener: () => void): unknown
}
import { run, type EventFanout } from "../server-context.js"

type SyncSocketState = "idle" | "draining" | "redraining" | "closed"

export const attachSyncEventSocket = async (
  db: CodevisorDatabaseService,
  fanout: EventFanout,
  since: number,
  socket: SyncEventSink,
  serverId: string,
  subjectId?: string,
  keepaliveMs = 25_000
): Promise<void> => {
  let hasCursor = since < Number.MAX_SAFE_INTEGER
  let cursor = hasCursor ? since : 0
  let state: SyncSocketState = "idle"
  const current = (): SyncSocketState => state
  const control = (kind: "keepalive" | "snapshot_required", revision: number): void => {
    socket.send(
      JSON.stringify({
        id: revision,
        serverId,
        kind,
        subjectId: subjectId ?? "",
        createdAt: new Date().toISOString(),
        payload: {}
      })
    )
  }
  const reset = (revision: number): void => {
    state = "closed"
    control("snapshot_required", revision)
    socket.close(1000, "snapshot required")
  }
  const drain = async (heartbeat = false): Promise<void> => {
    if (state === "closed") return
    if (state !== "idle") {
      state = "redraining"
      return
    }
    try {
      do {
        state = "draining"
        if (socket.bufferedAmount > 1024 * 1024) {
          reset(cursor)
          return
        }
        if (hasCursor) {
          const batch = await run(db.readSyncBatch(cursor, subjectId))
          if (current() === "closed") return
          if (batch.requiresSnapshot) {
            reset(batch.cursor)
            return
          }
          for (const event of batch.events) {
            if (socket.bufferedAmount > 1024 * 1024) {
              reset(batch.cursor)
              return
            }
            const id =
              subjectId === undefined ? (event.globalEventId ?? event.id) : event.subjectRevision!
            socket.send(JSON.stringify({ ...event, id, previousEventId: cursor }))
            cursor = id
          }
        }
        if (current() === "redraining") await setImmediate()
      } while (current() === "redraining")
      if (current() !== "closed" && heartbeat) control("keepalive", cursor)
    } catch {
      socket.close()
    } finally {
      if (current() !== "closed") state = "idle"
    }
  }
  const unsubscribe = fanout.subscribe((event) => {
    if (subjectId === undefined) {
      if (!hasCursor && event.globalEventId !== undefined) {
        cursor = event.globalEventId - 1
        hasCursor = true
      }
      void drain()
      return
    }
    if (event.subjectId !== subjectId) return
    const id = event.subjectRevision
    if (id === undefined) return
    if (!hasCursor) {
      cursor = id - 1
      hasCursor = true
    }
    if (id > cursor) void drain()
  })
  const timer = setInterval(() => void drain(true), keepaliveMs)
  timer.unref()
  socket.on("close", () => {
    state = "closed"
    clearInterval(timer)
    unsubscribe()
  })
  await drain(true)
}
