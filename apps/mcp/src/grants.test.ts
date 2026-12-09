import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { CLOUD_PROTOCOL_VERSION, encodeCloudFrame, type ExecutionJob } from "@codevisor/api"
import type { CloudSocket } from "@codevisor/cloud-client"
import type { McpAccessToken } from "@codevisor/cloud-realtime"
import { makeExecutionJobs, systemExecutionTimers } from "@codevisor/mcp/gateway-core"
import { afterEach, describe, expect, it } from "vitest"

import { GRANT_IDLE_MS, makeGrants } from "./grants.js"
import { presence } from "./hosted-test-support.js"

const dataDirs: Array<string> = []

afterEach(() => {
  for (const dir of dataDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

class RelaySocket implements CloudSocket {
  closed: number | undefined
  onopen: (() => void) | null = null
  onmessage: ((data: string | Uint8Array) => void) | null = null
  onclose: ((code: number) => void) | null = null
  onrejected: ((status: number) => void) | null = null

  constructor(readonly headers: Record<string, string>) {
    queueMicrotask(() => {
      this.onopen?.()
      this.onmessage?.(
        encodeCloudFrame({
          t: "welcome",
          protocol: CLOUD_PROTOCOL_VERSION,
          connectionId: "c-1",
          machines: [presence()]
        })
      )
    })
  }

  send(): void {}

  close(code?: number): void {
    this.closed = code
  }
}

const ticketBody = (ticket: string) => ({
  ticket,
  expiresAt: "2100-01-01T00:00:00.000Z",
  grant: { id: "grant-1", deviceId: "connected-agent:grant-1", clientName: "Claude" }
})

const setup = () => {
  const dataDir = mkdtempSync(join(tmpdir(), "codevisor-grants-"))
  dataDirs.push(dataDir)
  let now = 1_000_000
  let running: ReadonlyArray<ExecutionJob> = []
  const cancelled: Array<string> = []
  const sockets: Array<RelaySocket> = []
  const requests: Array<{ url: string; authorization: string | null }> = []
  let answer: () => Response = () => Response.json(ticketBody(`ticket-${requests.length}`))
  const jobs = {
    ...makeExecutionJobs({ dataDir, timers: systemExecutionTimers }),
    list: () => running,
    cancelSession: (sessionId: string) => {
      cancelled.push(sessionId)
    }
  }
  const grants = makeGrants({
    cloudUrl: "https://cloud.example",
    realtimeUrl: "https://cloud.example",
    socketFactory: (_url, headers) => {
      const socket = new RelaySocket(headers)
      sockets.push(socket)
      return socket
    },
    jobs,
    now: () => now,
    fetch: async (url, init) => {
      requests.push({
        url: url instanceof Request ? url.url : url.toString(),
        authorization: new Headers(init?.headers).get("authorization")
      })
      return answer()
    }
  })
  const access = (expiresAtMs = now + 60_000): McpAccessToken => ({
    userId: "user-1",
    clientId: "client-1",
    expiresAtMs
  })
  return {
    grants,
    access,
    sockets,
    requests,
    cancelled,
    advance: (ms: number) => {
      now += ms
    },
    runJob: (jobsRunning: ReadonlyArray<ExecutionJob>) => {
      running = jobsRunning
    },
    answerWith: (next: () => Response) => {
      answer = next
    }
  }
}

describe("connected-agent grants", () => {
  it("trades the access token for a relay ticket once and joins as the grant's device", async () => {
    const { grants, access, sockets, requests } = setup()

    const runtime = await grants.open(access(), "token-1")
    await grants.open(access(), "token-1")

    expect(runtime.grant).toEqual({
      id: "grant-1",
      deviceId: "connected-agent:grant-1",
      clientName: "Claude"
    })
    expect(runtime.fleet.peers().map((peer) => peer.name)).toEqual(["Studio"])
    expect(requests).toEqual([
      { url: "https://cloud.example/api/connected-agents/ticket", authorization: "Bearer token-1" }
    ])
    expect(sockets.map((socket) => socket.headers)).toEqual([{ "x-codevisor-ticket": "ticket-1" }])
  })

  it("drops a grant the moment its access is revoked and stops its jobs", async () => {
    const { grants, access, sockets, cancelled, answerWith } = setup()
    const runtime = await grants.open(access(), "token-1")

    expect(runtime.revoked()).toBe(false)
    sockets[0]?.onclose?.(4201)
    answerWith(() => Response.json({ error: "invalid_token" }, { status: 401 }))

    expect(runtime.revoked()).toBe(true)
    expect(cancelled).toEqual(["grant-1"])
    await expect(runtime.ready()).rejects.toMatchObject({ reason: "revoked" })
    await expect(grants.open(access(), "token-1")).rejects.toMatchObject({ reason: "revoked" })
  })

  it("treats a refused ticket as revoked only while the token is still valid", async () => {
    const { grants, access, answerWith } = setup()
    answerWith(() => Response.json({ error: "invalid_token" }, { status: 401 }))

    await expect(grants.open(access(), "token-1")).rejects.toMatchObject({ reason: "revoked" })
    await expect(grants.open(access(0), "token-old")).rejects.toMatchObject({
      reason: "unreachable"
    })
  })

  it("reports the cloud as unreachable when the ticket exchange fails", async () => {
    const { grants, access, answerWith } = setup()
    answerWith(() => Response.json({ error: "boom" }, { status: 500 }))
    await expect(grants.open(access(), "token-1")).rejects.toMatchObject({ reason: "unreachable" })

    answerWith(() => {
      throw new Error("offline")
    })
    await expect(grants.open(access(), "token-1")).rejects.toMatchObject({ reason: "unreachable" })
  })

  it("closes grants left idle unless they still have jobs running", async () => {
    const { grants, access, sockets, advance, runJob } = setup()
    await grants.open(access(), "token-1")
    advance(GRANT_IDLE_MS + 1)

    runJob([
      {
        jobId: "j-1",
        sessionId: "grant-1",
        description: "Run",
        state: "running",
        startedAt: "2100-01-01T00:00:00.000Z",
        elapsedMs: 1,
        running: [],
        logs: [],
        outputPath: "/tmp/j-1.log"
      }
    ])
    grants.sweep()
    expect(sockets[0]?.closed).toBeUndefined()

    runJob([])
    grants.sweep()
    expect(sockets[0]?.closed).toBe(1000)
  })
})
