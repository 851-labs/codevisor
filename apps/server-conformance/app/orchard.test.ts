import { jsonRequest } from "@codevisor/server/src/test-support.js"
import { expect, test, vi } from "vitest"

import { shaped } from "./reading.js"
import { openStudio, SLOW } from "./sandbox-studio.js"
import { openOrchard } from "./stand-in-orchard.js"

type Orchard = Awaited<ReturnType<typeof openOrchard>>

const startWithOrchard = async () => {
  let opened: Orchard | undefined
  const studio = await openStudio(async (containers) => {
    opened = await openOrchard(containers)
    return { provider: "tart-orchard", account: opened.account, profile: { cpu: 4, memoryGiB: 8 } }
  })
  if (opened === undefined) throw new Error("The stand-in Orchard didn't open")
  return { ...studio, orchard: opened }
}

test("creates a sandbox on an Orchard with its own certificate and removes it again", async () => {
  const { cloud, containers, studio, settled, create, deviceId, orchard } = await startWithOrchard()

  const created = await create({ name: "Garage" })
  expect(created.plan).toEqual(["create", "boot", "install", "signIn", "sync", "clone"])
  const ready = await settled(created.id, "ready")
  const guest = await containers.guest()
  expect(ready).toMatchObject({ platform: "darwin", deviceId: guest.deviceId })
  expect(await guest.get("/v1/workspaces")).toMatchObject([{ id: ready.workspaceId }])
  expect(orchard.vms()).toMatchObject([
    {
      name: `codevisor_${deviceId}_${created.id}`,
      image: "ghcr.io/cirruslabs/macos-tahoe-base:latest",
      username: "admin"
    }
  ])

  await vi.waitFor(() => expect(cloud.holderOf("sandbox-manager")).toBe(deviceId), SLOW)
  const removed = await jsonRequest(studio.server, `/v1/sandboxes/${created.id}`, {
    method: "DELETE"
  })
  expect(removed).toMatchObject({ status: 200, body: { destroyed: created.id } })
  await vi.waitFor(() => expect(orchard.vms()).toEqual([]), SLOW)
})

test("refuses an Orchard with another certificate, a wrong token or an old version", async () => {
  const { studio, containers } = await startWithOrchard()
  const orchard = await openOrchard(containers)
  const reasonAgainst = async (change: object) => {
    const { status, body } = await studio.post("/v1/sandbox-accounts", {
      provider: "tart-orchard",
      label: "Other",
      values: { ...orchard.account, ...change }
    })
    expect(status).toBeGreaterThanOrEqual(400)
    return shaped<{ error: string }>(body).error
  }

  expect(await reasonAgainst({ certificateFingerprint: "AB ".repeat(32) })).toContain(
    "certificate doesn't match the configured fingerprint"
  )
  await reasonAgainst({ certificateFingerprint: "" })
  expect(orchard.calls).toHaveLength(0)

  expect(await reasonAgainst({ serviceAccountToken: "guess" })).toContain("unknown service account")
  orchard.becomeVersion("0.50.3")
  expect(await reasonAgainst({})).toContain("Codevisor needs Orchard 0.51.0 or later")
})

test("says when no Orchard worker takes new machines", async () => {
  const { studio, profileId, orchard } = await startWithOrchard()
  const availability = () => studio.get("/v1/sandbox-profiles/availability")

  expect(await availability()).toEqual({ profiles: [{ profileId }] })
  orchard.pause()
  expect(await availability()).toEqual({
    profiles: [{ profileId, disabledReason: "No Orchard worker is accepting new VMs" }]
  })
})
