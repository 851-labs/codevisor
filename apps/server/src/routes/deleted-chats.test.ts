import { describe, expect, it } from "vitest"

import { jsonRequest } from "../test-support.js"
import { createFirstSession, setUpWorkspace } from "./session-test-support.js"

const deletedChat = async () => {
  const { server, workspace } = await setUpWorkspace()
  const { id } = await createFirstSession(server, workspace)
  expect((await jsonRequest(server, `/v1/sessions/${id}/queue`)).body).toEqual([])
  await jsonRequest(server, `/v1/sessions/${id}`, { method: "DELETE" })
  return { id, server }
}

describe("the queue of a chat that is gone", () => {
  it("isn't an empty one", async () => {
    const { id, server } = await deletedChat()

    expect(await jsonRequest(server, `/v1/sessions/${id}/queue`)).toMatchObject({
      status: 404,
      body: { error: `Session not found: ${id}` }
    })
  })

  it("takes no order and sends nothing", async () => {
    const { id, server } = await deletedChat()
    const ask = (path: string, method: string, body = {}) =>
      jsonRequest(server, `/v1/sessions/${id}/queue${path}`, { body: JSON.stringify(body), method })

    expect((await ask("", "PATCH", { queueItemIds: [] })).status).toBe(404)
    expect((await ask("/some-item", "PATCH", { text: "Hello" })).status).toBe(404)
    expect((await ask("/some-item", "DELETE")).status).toBe(404)
    expect((await ask("/some-item/send-now", "POST")).status).toBe(404)
  })
})
