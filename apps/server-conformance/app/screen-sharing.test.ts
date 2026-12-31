import { randomUUID } from "node:crypto"

import { jsonRequest } from "@codevisor/server/src/test-support.js"
import { describe, expect, it } from "vitest"

import { shaped, type JsonFields } from "./reading.js"
import { type MacAnswer, openMacApp } from "./stand-in-mac-app.js"
import { setForTest, startWithStandIns } from "./stand-in-server.js"

const key = "ab".repeat(32)
const media = { endpointId: key, directAddrs: ["127.0.0.1:4000"] }
const identity = { workspaceId: randomUUID(), paneId: randomUUID(), viewerId: randomUUID() }
const app = { key, name: "  My\n Mac " }
const start = {
  version: 1,
  operation: "start",
  ...identity,
  engine: "v2",
  media,
  app,
  intent: "open",
  proof: { nonce: "cd".repeat(32), signature: "ef".repeat(64) }
}
const active = { version: 1, status: "active", displays: [], session: key }

const openShare = async (answer: MacAnswer) => {
  setForTest("BLOOD_SERVER_USES_DESKTOP", "1")
  const { data, server } = await startWithStandIns([])
  const mac = await openMacApp(data, answer)
  const ask = async (asked: unknown) => {
    const request = { method: "POST", body: JSON.stringify(asked) }
    const { status, body } = await jsonRequest(server, "/v1/screen-sharing", request)
    return { status, body: shaped<JsonFields>(body, {}) }
  }
  return { ask, mac, server }
}

describe("screen sharing on a Mac", () => {
  it("passes a viewer's request on to the app", async () => {
    const { ask, mac } = await openShare(() => active)
    expect(await ask(start)).toEqual({ status: 200, body: active })
    expect(mac.heard).toEqual([
      {
        id: expect.any(String),
        type: "screenSharing",
        request: { ...start, app: { key, name: "My Mac" } }
      }
    ])
    expect((await ask({ version: 1, operation: "stop", ...identity })).status).toBe(200)
  })

  it("asks apps that don't say who they are to update", async () => {
    const { ask, mac } = await openShare(() => active)
    const { body } = await ask({ version: 1, operation: "capabilities", ...identity })
    expect(body).toMatchObject({ status: "unavailable", reason: "update-needed" })
    expect(mac.heard).toEqual([])
  })

  it.each([
    ["Invalid Screen Sharing identity", { ...start, paneId: "x" }],
    ["Invalid Screen Sharing identity", { ...start, app: { key: "x", name: "Mac" } }],
    ["Invalid Screen Sharing identity", { ...start, intent: undefined }],
    ["Invalid Screen Sharing identity", { ...start, session: "x" }],
    ["Invalid Screen Sharing media or display", { ...start, engine: undefined }],
    ["Invalid Screen Sharing media or display", { ...start, displayId: "x" }],
    [
      "Invalid Screen Sharing media or display",
      { ...start, media: { ...media, directAddrs: ["x".repeat(65)] } }
    ],
    ["Invalid Screen Sharing display", { ...start, operation: "heartbeat", displayId: "x" }],
    ["Invalid Screen Sharing request", { ...start, operation: "restart" }],
    ["Invalid Screen Sharing request", { ...start, version: 2 }]
  ])("refuses with '%s'", async (error, body) => {
    const { ask } = await openShare(() => active)
    expect(await ask(body)).toEqual({ status: 400, body: { error } })
  })

  it("explains why the Mac can't share", async () => {
    let message = "Screen Sharing host is stopped."
    const { ask, server } = await openShare(() => {
      throw new Error(message)
    })
    expect(await ask(start)).toMatchObject({
      status: 503,
      body: { error: expect.stringMatching(/sharing right now/) }
    })
    message = "Screen Sharing host timed out."
    expect((await ask(start)).status).toBe(504)
    message = "Anything else"
    expect((await ask(start)).body.error).toMatch(/Open or update Codevisor/)
    expect((await ask({ ...start, junk: "x".repeat(400_000) })).status).toBe(413)
    expect((await jsonRequest(server, "/v1/screen-sharing")).status).toBe(405)
  })
})
