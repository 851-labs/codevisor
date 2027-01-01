import type { CloudMachinePresence } from "@codevisor/api"
import { CodeExecutionToolError } from "@codevisor/automation"
import type { GatewayExchange } from "@codevisor/cloud-client"
import { describe, expect, it, vi } from "vitest"

import { makeMachineLink, type MachineLinkCloud } from "./machine-link.js"

const NOW = Date.parse("2100-01-01T12:00:00.000Z")
const origin = { machineId: "machine-self", machineName: "Studio", sessionId: "s-1" }

const presence = (overrides: Partial<CloudMachinePresence> = {}): CloudMachinePresence => ({
  deviceId: "device-laptop",
  serverId: "machine-laptop",
  name: "Laptop",
  os: "darwin",
  publicKey: "key",
  online: true,
  lastSeenAt: "2100-01-01T11:57:00.000Z",
  ...overrides
})

const ok = (result: unknown): GatewayExchange => ({ status: 200, body: JSON.stringify({ result }) })

const link = (
  options: {
    machines?: CloudMachinePresence[] | undefined
    cloud?: (deviceId: string) => Promise<GatewayExchange>
  } = {}
) => {
  const sent = { cloud: [] as unknown[] }
  const cloud: MachineLinkCloud = {
    deviceId: () => "device-self",
    machines: () => ("machines" in options ? options.machines : [presence()]),
    request: async (deviceId, body) => {
      sent.cloud.push(JSON.parse(body))
      return (options.cloud ?? (async () => ok("via cloud")))(deviceId)
    }
  }
  const machineLink = makeMachineLink({
    self: { id: "machine-self", name: () => "Studio", os: "darwin" },
    cloud,
    now: () => NOW
  })
  return { machineLink, sent }
}

const failure = async (promise: Promise<unknown>): Promise<CodeExecutionToolError> => {
  const error = await promise.then(
    () => undefined,
    (cause: unknown) => cause
  )
  if (!(error instanceof CodeExecutionToolError)) {
    throw new Error(`Expected a CodeExecutionToolError, got ${String(error)}`)
  }
  return error
}

it("reports the remote start round trip only above two seconds", async () => {
  let now = 0
  let latency = 2000
  const { machineLink } = link({
    cloud: async () => {
      now += latency
      return ok("done")
    }
  })
  const clock = vi.spyOn(performance, "now").mockImplementation(() => now)
  const log = vi.spyOn(console, "error").mockImplementation(() => undefined)
  try {
    const start = () =>
      machineLink.invoke("machine-laptop", "codevisor.agents.start", { prompt: "private" }, origin)
    await start()
    expect(log).not.toHaveBeenCalled()
    latency = 2001
    await start()
    expect(log).toHaveBeenCalledExactlyOnceWith(
      expect.stringMatching(/\[Studio\] agents.start: remote call took 2001 ms$/)
    )
  } finally {
    log.mockRestore()
    clock.mockRestore()
  }
})

describe("machine list", () => {
  it("merges this machine and hub presence under stable ids", async () => {
    const { machineLink } = link({
      machines: [
        presence(),
        presence({ deviceId: "device-self", serverId: "machine-self", name: "Studio" }),
        presence({
          deviceId: "device-old",
          serverId: undefined,
          name: "Old",
          os: undefined,
          online: false
        })
      ]
    })
    expect(await machineLink.list()).toEqual([
      { id: "machine-self", name: "Studio", os: "darwin", online: true, isCurrent: true },
      {
        id: "machine-laptop",
        name: "Laptop",
        os: "darwin",
        online: true,
        lastSeen: "2100-01-01T11:57:00.000Z",
        isCurrent: false
      },
      {
        id: "cloud:device-old",
        name: "Old",
        online: false,
        lastSeen: "2100-01-01T11:57:00.000Z",
        isCurrent: false
      }
    ])
  })
})

describe("ephemeral machines in the list", () => {
  it("carry their provider and owner", async () => {
    const ephemeral = { provider: "tart", ownerDeviceId: "device-self" }
    const { machineLink } = link({ machines: [presence({ ephemeral })] })

    expect((await machineLink.list())[1]).toMatchObject({ id: "machine-laptop", ephemeral })
  })
})

describe("machine list without hub presence", () => {
  it("lists only this machine before the hub reports peers", async () => {
    const { machineLink } = link({ machines: undefined })
    expect(await machineLink.list()).toEqual([
      { id: "machine-self", name: "Studio", os: "darwin", online: true, isCurrent: true }
    ])
  })
})

describe("sandboxes", () => {
  it("resolve as sandboxes", () => {
    const sandbox = presence({
      deviceId: "device-e2b",
      serverId: "machine-e2b",
      name: "E2B box",
      ephemeral: { provider: "e2b", ownerDeviceId: "device-self" }
    })
    expect(link({ machines: [presence(), sandbox] }).machineLink.resolve("E2B box")).toMatchObject({
      id: "machine-e2b",
      isSandbox: true
    })
    expect(link().machineLink.resolve("Laptop")).not.toHaveProperty("isSandbox")
  })
})

describe("machines that left the account", () => {
  it("are gone only once the hub has reported the account's machines", () => {
    expect(link().machineLink.isGone("machine-laptop")).toBe(false)
    expect(
      link({ machines: [presence({ online: false })] }).machineLink.isGone("machine-laptop")
    ).toBe(false)
    expect(link({ machines: [] }).machineLink.isGone("machine-laptop")).toBe(true)
    expect(link({ machines: [] }).machineLink.isGone("machine-self")).toBe(false)
    expect(link({ machines: [] }).machineLink.isGone("connected-agent:grant-1")).toBe(false)
    expect(link({ machines: undefined }).machineLink.isGone("machine-laptop")).toBe(false)
  })
})

describe("machine calls", () => {
  it("sends the call with its origin over the relay", async () => {
    const { machineLink, sent } = link()
    expect(
      await machineLink.invoke("machine-laptop", "xcode.build", { scheme: "App" }, origin)
    ).toBe("via cloud")
    expect(sent.cloud).toEqual([{ path: "xcode.build", args: { scheme: "App" }, origin }])
  })

  it("resolves machines by case-insensitive name", async () => {
    const { machineLink } = link()
    expect(await machineLink.invoke("LAPTOP", "search", {}, origin)).toBe("via cloud")
  })

  it("refuses unknown machines and calls to itself before sending anything", async () => {
    const { machineLink, sent } = link()
    const unknown = await failure(machineLink.invoke("nowhere", "x", {}, origin))
    expect(unknown.message).toBe('No machine "nowhere" on this account')
    expect(unknown.details).toEqual({
      machineId: "nowhere",
      name: "nowhere",
      lastSeen: null,
      phase: "before-send"
    })
    const self = await failure(machineLink.invoke("machine-self", "x", {}, origin))
    expect(self.code).toBeUndefined()
    expect((await failure(machineLink.invoke("studio", "x", {}, origin))).message).toBe(
      "Studio is the current machine; call its tools directly"
    )
    expect(sent).toEqual({ cloud: [] })
  })
})

describe("calling machine identity", () => {
  it("names a caller only when its device and key match a machine on the account", () => {
    const { machineLink } = link({
      machines: [
        presence(),
        presence({
          deviceId: "device-box",
          serverId: undefined,
          name: "Box",
          publicKey: "box-key"
        }),
        presence({ deviceId: "device-self", serverId: "machine-self", publicKey: "self-key" })
      ]
    })

    expect(machineLink.machineIdOf({ deviceId: "device-laptop", publicKey: "key" })).toBe(
      "machine-laptop"
    )
    expect(machineLink.machineIdOf({ deviceId: "device-box", publicKey: "box-key" })).toBe(
      "cloud:device-box"
    )
    expect(
      machineLink.machineIdOf({ deviceId: "device-laptop", publicKey: "other" })
    ).toBeUndefined()
    expect(machineLink.machineIdOf({ publicKey: "key" })).toBeUndefined()
    expect(
      machineLink.machineIdOf({ deviceId: "device-self", publicKey: "self-key" })
    ).toBeUndefined()
  })
})
