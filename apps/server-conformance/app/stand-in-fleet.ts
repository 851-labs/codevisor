import { randomUUID } from "node:crypto"

import { generateDeviceKeyPair } from "@codevisor/cloud-crypto"
import { expect, vi } from "vitest"

import { parsed, shaped } from "./reading.js"
import { newApp, openCloud, SESSION_TOKEN, type StandInCloud } from "./stand-in-cloud.js"
import { setForTest } from "./stand-in-server.js"
import { PATIENCE, startMachine, type MachineOptions } from "./tool-machine.js"

export type Machine = Awaited<ReturnType<typeof joinedMachine>>

export const joinedMachine = async (cloud: StandInCloud, name: string, options: MachineOptions) => {
  const machine = await startMachine(options)
  const { body } = await machine.post("/v1/cloud/connect", {
    serverUrl: cloud.url,
    sessionToken: SESSION_TOKEN,
    machineName: name
  })
  const { deviceId } = shaped<{ deviceId: string }>(body)
  await cloud.waitForLine(deviceId)
  return { ...machine, name, deviceId }
}

export const startFleet = async () => {
  setForTest("BLOOD_SERVER_JOINS_CLOUD", "1")
  const cloud = await openCloud()
  const studio = await joinedMachine(cloud, "Studio", {
    id: "machine-studio",
    project: "studio-project"
  })
  const laptop = await joinedMachine(cloud, "Laptop", {
    id: "machine-laptop",
    project: "laptop-project"
  })
  await vi.waitFor(async () => {
    expect(
      shaped<{ machines: Array<object> }>(await studio.get("/v1/machines")).machines
    ).toHaveLength(2)
  }, PATIENCE)
  return { cloud, studio, laptop }
}

export interface FleetAnswer {
  readonly status: number
  readonly body: { readonly result?: unknown; readonly error?: { readonly message: string } }
}

export const callerFrom = async (cloud: StandInCloud, target: Machine, serverId: string) => {
  const deviceId = randomUUID()
  const keys = generateDeviceKeyPair()
  cloud.enroll(deviceId, keys.publicKey)
  const presence = {
    deviceId,
    serverId,
    name: serverId,
    os: "darwin",
    publicKey: keys.publicKey,
    online: true,
    lastSeenAt: new Date().toISOString()
  }
  cloud.say(target.deviceId, { t: "presence", machine: presence })
  await vi.waitFor(async () => {
    expect(JSON.stringify(await target.get("/v1/machines"))).toContain(serverId)
  }, PATIENCE)

  return async (path: string, args: object, machineId = serverId): Promise<FleetAnswer> => {
    const channel = cloud.open(
      newApp({ deviceId, keys, kind: "machine" }),
      target.deviceId,
      "gateway",
      {}
    )
    channel.send({
      kind: "chunk",
      data: JSON.stringify({ path, args, origin: { machineId, machineName: serverId } })
    })
    channel.send({ kind: "end" })
    await vi.waitFor(() => expect(channel.values.at(-1)?.["kind"]).toBe("end"), PATIENCE)
    const text = channel.values
      .filter(({ kind }) => kind === "chunk")
      .map(({ data }) => String(data))
      .join("")
    return {
      status: Number(channel.values.at(-1)?.["status"]),
      body: parsed<FleetAnswer["body"]>(text)
    }
  }
}
