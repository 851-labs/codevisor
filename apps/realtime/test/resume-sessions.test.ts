import { describe, expect, it } from "vitest"

import { ResumeSessions } from "../src/resume-sessions.js"
import { withHubStorage } from "./hub-port-test-support.js"

describe("relay traffic while a machine reconnects", () => {
  it("keeps four seconds at three MiB per second in order across a hub restart", async () => {
    await withHubStorage(async (sql) => {
      const sessions = new ResumeSessions(sql, 60_000)
      const token = await sessions.register("link", "machine", "peer", undefined)
      sessions.markDisconnected("link", Date.now())
      const chunk = new Uint8Array(64 * 1024)
      for (let index = 0; index < 192; index++) {
        chunk[0] = index
        expect(sessions.buffer("link", chunk, "machine")).toBe(true)
      }
      const restarted = new ResumeSessions(sql, 60_000)
      expect((await restarted.tryResume("machine", token, Date.now()))?.connection_id).toBe("link")
      const order = Array.from(restarted.drainBuffers("link"), (frame) => frame[0])
      expect(order).toEqual(Array.from({ length: 192 }, (_, index) => index))
      expect(Array.from(restarted.drainBuffers("link"))).toEqual([])
    })
  })

  it("counts bytes queued before the upgrade and bounds both budgets", async () => {
    await withHubStorage((sql) => {
      sql.exec(
        "INSERT INTO session_buffers (connection_id, seq, message) VALUES (?, ?, ?)",
        "app",
        1,
        new ArrayBuffer(1)
      )
      const sessions = new ResumeSessions(sql, 60_000)
      expect(sessions.buffer("app", new Uint8Array(256 * 1024 - 1), "app")).toBe(true)
      expect(sessions.buffer("app", new Uint8Array(1), "app")).toBe(false)
      const chunk = new Uint8Array(128 * 1024)
      for (let index = 0; index < 128; index++)
        expect(sessions.buffer("machine", chunk, "machine")).toBe(true)
      expect(sessions.buffer("machine", new Uint8Array(1), "machine")).toBe(false)
      for (const message of sessions.drainBuffers("machine")) {
        expect(message.length).toBe(chunk.length)
        break
      }
      expect(Array.from(sessions.drainBuffers("machine"))).toEqual([])
    })
  })
})
