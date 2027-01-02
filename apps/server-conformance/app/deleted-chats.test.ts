import { decode, SessionSummary } from "@codevisor/api"
import { jsonRequest } from "@codevisor/server/src/test-support.js"
import { expect, it, vi } from "vitest"

import { shaped } from "./reading.js"
import { PATIENCE, startMachine } from "./tool-machine.js"

const MORE_THAN_EVENT_WORKERS = 20

it("keeps the other chats going when deleted ones still have something to say", async () => {
  const { server, agents, newChat, ask, get, items } = await startMachine()
  const agentOf = (chat: string) =>
    vi.waitFor(async () => {
      const { session } = shaped<{ session: unknown }>(await get(`/v1/sessions/${chat}`))
      return decode(SessionSummary)(session).agentSessionId ?? expect.fail("no agent yet")
    }, PATIENCE)
  const answers = async (chat: string) =>
    (await items(chat)).flatMap(({ role, text }) => (role === "assistant" ? [text] : []))
  const talkTo = async (chat: string, words: string) => {
    await ask(chat, words)
    await vi.waitFor(async () => expect((await answers(chat)).at(-1)).toContain(words), PATIENCE)
  }
  const other = await newChat("Other")
  const agentsOfDeleted: Array<string> = []
  for (let count = 0; count < MORE_THAN_EVENT_WORKERS; count++) {
    const { id } = await newChat("Deleted")
    await talkTo(id, "hello")
    agentsOfDeleted.push(await agentOf(id))
    await jsonRequest(server, `/v1/sessions/${id}`, { method: "DELETE" })
  }

  for (const agent of agentsOfDeleted) {
    await agents.sinks.get(agent)?.({
      kind: "session.output",
      subjectId: agent,
      payload: { text: "One more thing" }
    })
  }

  await talkTo(other.id, "are you there?")
}, 60_000)
