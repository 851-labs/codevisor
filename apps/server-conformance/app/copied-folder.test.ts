import { cpSync, existsSync, readFileSync, rmSync } from "node:fs"
import { join } from "node:path"

import { expect, test, vi } from "vitest"

import { expectPrivateFile } from "./private-file.js"
import { parsed, shaped } from "./reading.js"
import { freePort, homeWithTmp, patience, ready, serve } from "./served.js"
import { openCloud, SESSION_TOKEN, type StandInCloud } from "./stand-in-cloud.js"

interface Joined {
  readonly serverUrl: string
  readonly deviceId: string
  readonly secretKey: string
  readonly apiKey: string
  readonly machineName?: string
}

const cloudOf = (home: string) =>
  parsed<Joined>(readFileSync(join(home, "data/cloud.json"), "utf8"))

const startOn = async (computer: string, home: string, cloud: StandInCloud) => {
  const served = serve(home, ["--preferred-port", String(await freePort())], {
    CODEVISOR_DEV_INSTANCE_ID: "copies",
    CODEVISOR_DEV_CLOUD_URL: cloud.url,
    CODEVISOR_DEV_COMPUTER: computer
  })
  const url = await ready(home, served)
  const ask = async <T>(path: string, body?: object) => {
    const sent = { method: "POST", headers: { "content-type": "application/json" } }
    const answer = await fetch(
      `${url}${path}`,
      body === undefined ? {} : { ...sent, body: JSON.stringify(body) }
    )
    return shaped<T>(await answer.json())
  }
  const id = async () => (await ask<{ id: string }>("/v1/info")).id
  return { served, ask, id }
}

const joinedComputer = async () => {
  const cloud = await openCloud()
  const home = homeWithTmp()
  const first = await startOn("first", home, cloud)
  const { deviceId } = await first.ask<{ deviceId: string }>("/v1/cloud/connect", {
    serverUrl: cloud.url,
    sessionToken: SESSION_TOKEN,
    machineName: "Studio",
    managedBy: "app"
  })
  await cloud.waitForLine(deviceId)
  const project = await first.ask<{ id: string }>("/v1/projects", {
    name: "Copied",
    folderPath: home
  })
  return { cloud, home, first, deviceId, project }
}

const copied = (home: string) => {
  const copy = homeWithTmp()
  cpSync(join(home, "data"), join(copy, "data"), { recursive: true })
  for (const held of ["server-port.json", "codevisor-server.sqlite.lock"])
    rmSync(join(copy, "data", held), { recursive: true, force: true })
  return copy
}

test("a copied folder becomes a computer of its own in the same account", async () => {
  const { cloud, home, first, deviceId, project } = await joinedComputer()
  const before = cloudOf(home)
  const copy = copied(home)

  const second = await startOn("second", copy, cloud)
  await vi.waitFor(() => expect(existsSync(join(copy, "data/cloud.json"))).toBe(true), patience)
  const own = cloudOf(copy)
  const line = await cloud.waitForLine(own.deviceId)

  expect(own.deviceId).not.toBe(deviceId)
  expect(own.secretKey).not.toBe(before.secretKey)
  expect(own.apiKey).not.toBe(before.apiKey)
  expect(own.machineName).toBe("Studio")
  expectPrivateFile(join(copy, "data/cloud.json"))
  expect(existsSync(join(copy, "data/cloud-brought.json"))).toBe(false)
  expect(await second.id()).not.toBe(await first.id())
  expect(line.hello.device).toMatchObject({ serverId: await second.id() })
  expect(
    (await second.ask<Array<{ id: string; locations: unknown }>>("/v1/projects")).find(
      ({ id }) => id === project.id
    )?.locations
  ).toMatchObject([{ serverId: await second.id(), folderPath: home }])

  expect(cloudOf(home)).toEqual(before)
  expect(cloud.isOnline(deviceId)).toBe(true)
  expect(await first.ask("/v1/cloud")).toMatchObject({ connected: true, deviceId })
})

test("the same folder keeps its ID when its server starts again", async () => {
  const { cloud, home, first, deviceId } = await joinedComputer()
  const id = await first.id()
  first.served.child.kill("SIGKILL")
  await first.served.exit

  const again = await startOn("first", home, cloud)

  expect(await again.id()).toBe(id)
  expect(cloudOf(home).deviceId).toBe(deviceId)
})

test("a copy whose sign-in isn't valid any more asks for a new one and then joins", async () => {
  const { cloud, home, first } = await joinedComputer()
  const copy = copied(home)
  await first.ask("/v1/cloud/disconnect", {})

  const second = await startOn("second", copy, cloud)
  await vi.waitFor(async () => {
    expect(await second.ask("/v1/cloud")).toEqual({ connected: false, needsSignIn: "copied" })
  }, patience)
  expect(second.served.output()).toContain("Sign in again on this one")

  await second.ask("/v1/cloud/connect", {
    serverUrl: cloud.url,
    sessionToken: SESSION_TOKEN,
    managedBy: "app"
  })
  expect(await second.ask("/v1/cloud")).toMatchObject({ connected: true })
  expect(existsSync(join(copy, "data/cloud-brought.json"))).toBe(false)
})
