import type { HarnessAccountContext } from "@codevisor/agent-runtime"
import { describe, expect, it, vi } from "vitest"

import {
  harnessKitSelection,
  kitAcpWire,
  kitCodexClient,
  makeKitCodexPool,
  makeKitServerPool
} from "./native.js"

const profile: HarnessAccountContext = { id: "one", profileKind: "managed" }
const launch = { command: "/bin/test", cwd: "/project", env: { A: "1", B: "2" } }
const token = (id: string) =>
  vi.fn(async (_rejected?: string) => ({
    accountId: id,
    accessToken: "first"
  }))
const connected = () => {
  const stop = vi.fn()
  const client = kitCodexClient({
    isOpen: () => true,
    onLine: vi.fn(),
    close: stop,
    send: vi.fn(),
    onFailure: vi.fn(),
    onMessage: vi.fn()
  })
  return { client, stop }
}

it("keeps built-in providers by default and enables explicit combinations", () => {
  expect(harnessKitSelection(undefined)).toEqual({
    acp: false,
    claude: false,
    codex: false,
    shared: false,
    prototype: false
  })
  expect(harnessKitSelection("1")).toEqual({
    acp: true,
    claude: true,
    codex: true,
    shared: false,
    prototype: false
  })
  expect(harnessKitSelection(" claude, codex-shared ")).toEqual({
    acp: false,
    claude: true,
    codex: true,
    shared: true,
    prototype: false
  })
  expect(harnessKitSelection("prototype").prototype).toBe(true)
  expect(harnessKitSelection("acp-agents").acp).toBe(false)
})

it("preserves ACP extensions and authenticates only an advertised method", async () => {
  const response = {
    protocolVersion: 1,
    agentCapabilities: { mcpCapabilities: { http: true } },
    authMethods: [{ id: "key" }],
    _meta: { vendor: { beta: true } }
  }
  const initialize = async () => response
  const authenticate = vi.fn(async () => ({}))
  await expect(
    kitAcpWire.initialize({
      initialize,
      authentication: { methodId: "unknown", authenticate }
    })
  ).rejects.toThrow("Unsupported authentication method")
  expect(authenticate).not.toHaveBeenCalled()
  await expect(
    kitAcpWire.initialize({
      initialize,
      authentication: { methodId: "key", authenticate }
    })
  ).resolves.toBe(response)
  expect(authenticate).toHaveBeenCalledExactlyOnceWith("key")
})

it("forwards only JSON object notifications on a line-based Codex transport", () => {
  let deliver: (line: string) => void
  const client = kitCodexClient({
    isOpen: () => true,
    onLine: (handler) => {
      deliver = handler
    },
    onFailure: vi.fn(),
    send: vi.fn(),
    close: vi.fn()
  })
  const received = vi.fn()
  client.onNotification(received)
  for (const line of [
    "invalid",
    "[]",
    "null",
    JSON.stringify({ method: "skills/changed", params: {} })
  ]) {
    deliver!(line)
  }
  expect(received).toHaveBeenCalledExactlyOnceWith("skills/changed", {})
  client.close()
})

describe("Codex worker scopes", () => {
  it("keeps auth available until the last chat requests an exclusive stop", async () => {
    const acquire = makeKitCodexPool()
    const account = { ...profile, oauth: { token: token("same") } }
    const { client } = connected()
    const killAndWait = vi.fn(async () => {})
    const open = vi.fn(async (_oauth?: HarnessAccountContext["oauth"]) => ({
      ...client,
      killAndWait
    }))
    const a = await acquire(launch, account, open)
    const b = await acquire(launch, account, open)
    const refresh = open.mock.calls[0]?.[0]
    expect(a.killAndWait?.()).toBeUndefined()
    expect(killAndWait).not.toHaveBeenCalled()
    await b.closeAndWait?.()
    await expect(refresh?.token()).resolves.toMatchObject({ accountId: "same" })
    await a.killAndWait?.()
    expect(killAndWait).toHaveBeenCalledTimes(1)
    await expect(refresh?.token()).rejects.toThrow("account closed")
  })

  it("shares equivalent environments until the last lease closes", async () => {
    const acquire = makeKitCodexPool()
    const { client, stop } = connected()
    const open = vi.fn(async () => client)
    const [a, b] = await Promise.all([
      acquire(launch, profile, open),
      acquire({ ...launch, env: { B: "2", A: "1" } }, profile, open)
    ])
    expect(open).toHaveBeenCalledTimes(1)
    await a.closeAndWait?.()
    expect(stop).not.toHaveBeenCalled()
    await b.closeAndWait?.()
    expect(stop).toHaveBeenCalledTimes(1)
  })

  it("separates credentials, account IDs and profiles, directories, executables and feature flags", async () => {
    const acquire = makeKitCodexPool()
    const open = vi.fn(async () => connected().client)
    const leases = await Promise.all([
      acquire(launch, profile, open),
      acquire(launch, { ...profile, id: "two" }, open),
      acquire(launch, { ...profile, profileKind: "default" }, open),
      acquire({ ...launch, env: { ...launch.env, A: "new" } }, profile, open),
      acquire({ ...launch, command: "/other" }, profile, open),
      acquire({ ...launch, disabledFeatures: ["goals"] }, profile, open),
      acquire({ ...launch, cwd: "/other" }, profile, open),
      acquire(launch, { ...profile, oauth: { token: token("first") } }, open),
      acquire(launch, { ...profile, oauth: { token: token("second") } }, open)
    ])
    expect(open).toHaveBeenCalledTimes(leases.length)
    for (const lease of leases) await lease.closeAndWait?.()
  })

  it("refreshes from the remaining chat after its opener closes", async () => {
    const a = token("same")
    const b = token("same")
    const acquire = makeKitCodexPool()
    const { client, stop } = connected()
    const open = vi.fn(async (_oauth?: HarnessAccountContext["oauth"]) => client)
    const first = await acquire(launch, { ...profile, oauth: { token: a } }, open)
    const second = await acquire(launch, { ...profile, oauth: { token: b } }, open)
    const refresh = open.mock.calls[0]?.[0]
    expect(open).toHaveBeenCalledTimes(1)
    expect(refresh).toBeDefined()
    await refresh?.token("old")
    expect(a).toHaveBeenCalledWith("old")
    first.close()
    await first.closeAndWait?.()
    b.mockResolvedValueOnce({ accountId: "same", accessToken: "next" })
    await expect(refresh?.token("first")).resolves.toMatchObject({ accessToken: "next" })
    expect(b).toHaveBeenCalledWith("first")
    expect(stop).not.toHaveBeenCalled()
    b.mockResolvedValueOnce({ accountId: "changed", accessToken: "bad" })
    await expect(refresh?.token()).rejects.toThrow("account changed")
    await second.closeAndWait?.()
    await expect(refresh?.token()).rejects.toThrow("account closed")
    expect(stop).toHaveBeenCalledTimes(1)
  })

  it("drops callbacks for a failed launch and bypasses chat-specific credentials", async () => {
    const acquire = makeKitCodexPool()
    const oauth = { token: token("same") }
    const account = { ...profile, oauth }
    const failed = vi.fn(async (_oauth?: HarnessAccountContext["oauth"]) =>
      Promise.reject(new Error("launch failed"))
    )
    await expect(acquire(launch, account, failed)).rejects.toThrow("launch failed")
    await expect(failed.mock.calls[0]?.[0]?.token()).rejects.toThrow("account closed")
    const open = vi.fn(async () => connected().client)
    const chat = { ...account, forChat: () => profile }
    const one = await acquire(launch, chat, open)
    const two = await acquire(launch, chat, open)
    expect(open).toHaveBeenCalledTimes(2)
    one.close()
    two.close()
  })
})

const makeServer = () => ({ stop: vi.fn(async () => undefined), exited: vi.fn(() => false) })

it("drains a compatible native OpenCode server only on its last release and replaces stale leases", async () => {
  const pool = makeKitServerPool<ReturnType<typeof makeServer>>()
  const start = vi.fn(async () => makeServer())
  const a = await pool.acquire("first", start)
  const b = await pool.acquire("first", start)
  const other = await pool.acquire("second", start)
  expect(start).toHaveBeenCalledTimes(2)
  expect(a.server).toBe(b.server)
  expect(a.server).not.toBe(other.server)
  await a.release()
  expect(a.server.stop).not.toHaveBeenCalled()
  b.server.exited.mockReturnValue(true)
  const fresh = await pool.acquire("first", start)
  expect(fresh.server).not.toBe(b.server)
  await b.release()
  expect(a.server.stop).toHaveBeenCalledOnce()
  expect(fresh.server.stop).not.toHaveBeenCalled()
  await Promise.all([fresh.release(), other.release()])
  expect(fresh.server.stop).toHaveBeenCalledOnce()
  expect(other.server.stop).toHaveBeenCalledOnce()
})
