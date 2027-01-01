import { afterEach, describe, expect, it, vi } from "vitest"

import { gatewayRequest, pair } from "./machine-peers-test-support.js"
import { gatewayOperation, RelayTraffic } from "./relay-traffic.js"

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe("incoming relay traffic", () => {
  it("uses one threshold across senders and clears quiet and busy minutes", () => {
    vi.useFakeTimers()
    const logs: string[] = []
    const traffic = new RelayTraffic(
      () => [
        { deviceId: "one", name: "first", publicKey: "not logged", online: true, lastSeenAt: "" }
      ],
      (line) => logs.push(line)
    )
    traffic.record("one", "gateway.data", 60_000_000)
    vi.advanceTimersByTime(60_000)
    expect(logs).toEqual([])
    traffic.record("two", "gateway-reply.data", 30_000_000)
    traffic.record("two", "gateway-reply.data", 20_000_000)
    traffic.record("one", "http.data", 10_000_001)
    vi.advanceTimersByTime(59_999)
    expect(logs).toEqual([])
    vi.advanceTimersByTime(1)
    expect(logs).toEqual([
      'relay received 60000001 bytes in 60000 ms [{"machine":"two","kind":"gateway-reply.data","bytes":50000000},{"machine":"first","kind":"http.data","bytes":10000001}]'
    ])
    traffic.record("three", "ws.data", 70_000_000)
    traffic.stop()
    vi.advanceTimersByTime(60_000)
    expect(logs).toHaveLength(1)
  })

  it("identifies both directions from encrypted frames without including message contents", async () => {
    const record = vi.spyOn(RelayTraffic.prototype, "record")
    const enabled = { onTraffic: () => undefined }
    const { a, b } = pair({ a: enabled, b: enabled })
    try {
      const body = JSON.stringify({ path: "fleet.sandbox_chats", args: { text: "private" } })
      expect((await gatewayRequest(a, b, body)).status).toBe(200)
      expect(record).toHaveBeenCalledWith("a", "fleet.sandbox_chats.data", expect.any(Number))
      expect(record).toHaveBeenCalledWith("b", "fleet.sandbox_chats-reply.data", expect.any(Number))
      expect(JSON.stringify(record.mock.calls)).not.toContain("private")
      expect(gatewayOperation({ kind: "chunk", data: '{"path":"private"}' })).toBe("gateway")
    } finally {
      a.h.connection.stop()
      b.h.connection.stop()
    }
  })
})
