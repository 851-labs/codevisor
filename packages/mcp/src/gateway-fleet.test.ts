import type { CloudMachinePresence } from "@codevisor/api"
import { CodeExecutionToolError } from "@codevisor/automation/code-execution"
import { GatewayChannelError, type GatewayExchange } from "@codevisor/cloud-client"
import { describe, expect, it } from "vitest"

import { makeFleet, PeerAnswerError, relativeAge } from "./gateway-fleet.js"

const NOW = Date.parse("2100-01-01T12:00:00.000Z")
const origin = { machineId: "connected-agent:grant-1", machineName: "Claude" }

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

const fleetWith = (
  answer: (deviceId: string) => Promise<GatewayExchange> = async () => ok("done"),
  machines: ReadonlyArray<CloudMachinePresence> = [presence()]
) => {
  const sent: Array<{ deviceId: string; body: unknown }> = []
  const fleet = makeFleet({
    cloud: {
      machines: () => machines,
      request: async (deviceId, body) => {
        sent.push({ deviceId, body: JSON.parse(body) })
        return answer(deviceId)
      }
    },
    now: () => NOW,
    isSelf: () => false
  })
  const laptop = fleet.byId("machine-laptop")!
  return { fleet, laptop, sent }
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

describe("the account's machines", () => {
  it("are known by stable ids, with a device id standing in for a machine without a server", () => {
    const { fleet } = fleetWith(undefined, [
      presence(),
      presence({ deviceId: "device-pi", serverId: undefined, name: "Pi", online: false })
    ])
    expect(fleet.summaries()).toEqual([
      {
        id: "machine-laptop",
        name: "Laptop",
        os: "darwin",
        online: true,
        lastSeen: "2100-01-01T11:57:00.000Z",
        isCurrent: false
      },
      {
        id: "cloud:device-pi",
        name: "Pi",
        os: "darwin",
        online: false,
        lastSeen: "2100-01-01T11:57:00.000Z",
        isCurrent: false
      }
    ])
    expect(fleet.byName("pi")?.id).toBe("cloud:device-pi")
  })
})

describe("calls to a machine", () => {
  it("are reached by the entry that is online when a machine has signed in twice", () => {
    const entries = [presence(), presence({ deviceId: "device-before", online: false })]
    for (const machines of [entries, entries.toReversed()]) {
      const { fleet } = fleetWith(undefined, machines)
      expect(fleet.peers().map((peer) => peer.presence.deviceId)).toEqual(["device-laptop"])
    }
  })

  it("send the call with its origin to the machine's device", async () => {
    const { fleet, laptop, sent } = fleetWith()
    expect(await fleet.invoke(laptop, "xcode.build", { scheme: "App" }, origin)).toBe("done")
    expect(sent).toEqual([
      { deviceId: "device-laptop", body: { path: "xcode.build", args: { scheme: "App" }, origin } }
    ])
  })

  it("report a relay loss mid-call as in-flight", async () => {
    const { fleet, laptop } = fleetWith(async () =>
      Promise.reject(new GatewayChannelError("in-flight", "peer-gone"))
    )
    const error = await failure(fleet.invoke(laptop, "search", {}, origin))
    expect(error.message).toBe(
      "Lost connection to Laptop mid-call; the tool may or may not have completed"
    )
    expect(error.details).toMatchObject({ phase: "in-flight" })
  })

  it("report an unreachable machine as offline with its last-seen age", async () => {
    const { fleet, laptop } = fleetWith(async () =>
      Promise.reject(new GatewayChannelError("before-send", "undeliverable"))
    )
    const error = await failure(fleet.invoke(laptop, "search", {}, origin))
    expect(error.message).toBe("Laptop is offline (last seen 3m ago)")
    expect(error.details).toEqual({
      machineId: "machine-laptop",
      name: "Laptop",
      lastSeen: "2100-01-01T11:57:00.000Z",
      phase: "before-send"
    })
  })

  it("say so when the target predates cross-machine calls", async () => {
    const { fleet, laptop } = fleetWith(async () =>
      Promise.reject(new GatewayChannelError("before-send", "refused", "unsupported"))
    )
    const error = await failure(fleet.invoke(laptop, "x", {}, origin))
    expect(error.message).toBe(
      "Laptop runs a Codevisor version that can't take calls from other machines; update it"
    )
    expect(error.details).toMatchObject({ phase: "before-send" })
  })

  it("re-throw the target's own tool error unchanged", async () => {
    const nested = {
      message: "Phone is offline",
      code: "machine_unavailable",
      details: { machineId: "machine-phone", phase: "before-send" }
    }
    const coded = fleetWith(async () => ({ status: 422, body: JSON.stringify({ error: nested }) }))
    const error = await failure(coded.fleet.invoke(coded.laptop, "x", {}, origin))
    expect({ message: error.message, code: error.code, details: error.details }).toEqual(nested)
    expect(error).toBeInstanceOf(PeerAnswerError)
    expect(error).toMatchObject({ status: 422 })

    const plain = fleetWith(async () => ({
      status: 422,
      body: JSON.stringify({ error: { message: "bad" } })
    }))
    const bare = await failure(plain.fleet.invoke(plain.laptop, "x", {}, origin))
    expect([bare.message, bare.code, bare.details]).toEqual(["bad", undefined, undefined])
  })

  it.each([
    [{ status: 500, body: '{"error":"Internal"}' }, "Laptop answered HTTP 500: Internal"],
    [{ status: 502, body: "<html>" }, "Laptop answered HTTP 502"],
    [{ status: 200, body: "{}" }, "Laptop answered HTTP 200"]
  ])("turn an unexpected answer into a tool error", async (answer, message) => {
    const { fleet, laptop } = fleetWith(async () => answer)
    const error = await failure(fleet.invoke(laptop, "x", {}, origin))
    expect(error.message).toBe(message)
    expect(error).toMatchObject({ status: answer.status })
  })

  it("pass the caller's abort through untouched", async () => {
    const reason = new Error("aborted by caller")
    const { fleet, laptop } = fleetWith(async () => Promise.reject(reason))
    await expect(fleet.invoke(laptop, "x", {}, origin)).rejects.toBe(reason)
  })
})

describe("relative ages", () => {
  it.each([
    ["2100-01-01T11:59:30.000Z", "just now"],
    ["2100-01-01T11:15:00.000Z", "45m ago"],
    ["2100-01-01T02:00:00.000Z", "10h ago"],
    ["2099-12-28T12:00:00.000Z", "4d ago"]
  ])("formats %s", (iso, expected) => {
    expect(relativeAge(iso, NOW)).toBe(expected)
  })
})
