import { describe, expect, it } from "vitest"

import { jsonRequest, run } from "../test-support.js"
import { createFirstSession, setUpWorkspace } from "./session-test-support.js"

interface Hit {
  readonly itemId: string
  readonly snippet: string
}

const longChat = async () => {
  const { server, services, workspace } = await setUpWorkspace()
  const { id } = await createFirstSession(server, workspace)
  const say = (payload: object) => run(services.db.appendEvent("session.output", id, payload))
  await say({ role: "user", text: "Run the tests", messageId: "first", startsTurn: true })
  await say({
    sessionUpdate: "tool_call",
    toolCallId: "tests",
    title: "Ran tests",
    kind: "execute",
    status: "completed",
    rawOutput: "All passed"
  })
  for (let at = 0; at < 60; at += 1) {
    const words = `Message ${at}`
    await run(services.db.appendConversationItem(id, "user", `m-${at}`, words, false))
  }
  const read = (chat: string, item: string) =>
    jsonRequest(server, `/v1/agents/${chat}/items/${encodeURIComponent(item)}`)
  const search = async (query: string): Promise<ReadonlyArray<Hit>> => {
    const { body } = await jsonRequest(server, `/v1/agents/${id}/search?${query}`)
    return (body as { readonly items: ReadonlyArray<Hit> }).items
  }
  return { id, read, search }
}

describe("one item of a long chat", () => {
  it("is read whole, from its first turn to its last message", async () => {
    const { id, read, search } = await longChat()
    const [tool] = await search("kinds=tool")
    const [last] = await search("kinds=user&last=1")

    expect(await read(id, tool!.itemId)).toMatchObject({
      status: 200,
      body: { itemId: tool!.itemId, kind: "tool", output: "All passed" }
    })
    expect(await read(id, last!.itemId)).toMatchObject({
      status: 200,
      body: { kind: "user", text: "Message 59" }
    })
  })

  it("isn't found under a wrong id, or in another chat", async () => {
    const { id, read, search } = await longChat()
    const [tool] = await search("kinds=tool")
    const message = tool!.itemId.split(":")[0]!

    for (const wrong of ["nothing", message, `${message}:tool:other`, `${message}x`]) {
      expect(await read(id, wrong)).toEqual({
        status: 404,
        body: { error: `Item not found: ${wrong}` }
      })
    }
    expect((await read("00000000-0000-4000-8000-000000000000", tool!.itemId)).status).toBe(404)
  })
})
