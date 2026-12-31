import { expect, it } from "vitest"

import { base, completedItem, done, notify, startedItem } from "../runner/codex-scripts.mjs"
import { type JsonFields } from "./reading.js"
import { startSandbox, turnsEnded } from "./stand-in-sandbox.js"

const says = (text: string) =>
  notify("item/agentMessage/delta", { itemId: "message-1", delta: text })
const texts = (events: ReadonlyArray<{ payload: JsonFields }>): string =>
  events
    .map(({ payload }) =>
      payload["sessionUpdate"] === "agent_message_chunk" ? payload["content"]?.text : ""
    )
    .join("")

const hello = {
  ...base,
  turns: {
    hello: [
      startedItem({ type: "agentMessage", id: "message-1" }),
      says("Hi "),
      says("there"),
      completedItem({ type: "agentMessage", id: "message-1", text: "Hi there" }),
      done()
    ]
  }
}

it("answers a prompt from the cloud and uploads the turn", async () => {
  const sandbox = await startSandbox({ codex: hello })
  const chat = sandbox.chats.newChat()
  const started = await sandbox.send(chat, chat.start)
  await sandbox.acknowledged(started)
  await sandbox.prompt(chat, "hello")

  const events = await turnsEnded(chat)
  expect(texts(events)).toBe("Hi there")
  expect(events.map(({ seq }) => seq)).toEqual(
    events.map(({ seq }) => seq).toSorted((a, b) => a - b)
  )
})
