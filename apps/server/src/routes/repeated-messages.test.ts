import { mkdirSync, mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { TranscriptPage, type PromptQueueItem } from "@codevisor/api"
import { Schema } from "effect"
import { describe, expect, it } from "vitest"

import {
  bodyId,
  jsonRequest,
  makeServices,
  run,
  startWithApp,
  tempDirs,
  waitFor
} from "../test-support.js"

const LONG = "Build failed. ".repeat(3_000)
const reviewer = { agentId: "11111111-1111-4111-8111-111111111111", machineId: "server-a" }

const chatWithAnswered = async (message: Partial<PromptQueueItem>) => {
  const { agents, services } = await makeServices("server-a")
  const server = await startWithApp(services)
  const folderPath = join(mkdtempSync(join(tmpdir(), "codevisor-repeated-")), "repo")
  tempDirs.push(folderPath)
  mkdirSync(folderPath, { recursive: true })
  const post = (path: string, body: unknown) =>
    jsonRequest(server, path, { method: "POST", body: JSON.stringify(body) })
  const projectId = bodyId(await post("/v1/projects", { folderPath }))
  const chat = bodyId(
    await post("/v1/sessions", { harnessId: "codex", projectId, title: "Repeat" })
  )

  const { text = "", origin, sentByAgentId } = message
  const source = sentByAgentId === undefined ? undefined : { sentByAgent: reviewer }
  const sent = await run(
    services.db.createPromptQueueItem(chat, text, [], undefined, undefined, origin, source)
  )
  await post(`/v1/sessions/${chat}/queue/${sent.id}/send-now`, {})
  const itemsBefore = async (before?: string): Promise<TranscriptPage["items"]> => {
    const query = before === undefined ? "" : `?before=${before}`
    const { body } = await jsonRequest(server, `/v1/sessions/${chat}/transcript${query}`)
    const { items, nextBefore } = Schema.decodeUnknownSync(TranscriptPage)(body)
    if (nextBefore === undefined) return items
    return [...(await itemsBefore(nextBefore)), ...items]
  }
  const messages = async () => (await itemsBefore()).filter(({ role }) => role === "user")
  const isIdle = async () => {
    const last = (await itemsBefore()).at(-1)
    return last?.role === "assistant" && !last.isGenerating
  }
  await waitFor(isIdle)
  const queue = () => run(services.db.listPromptQueue(chat))
  return { agents, chat, id: sent.id, isIdle, messages, post, queue }
}

describe("sending a message again that the chat already has", () => {
  it.each([
    ["an event", { text: LONG, origin: "system" }, { origin: "event" }],
    [
      "another agent",
      { text: "Look again", sentByAgentId: reviewer.agentId },
      { sentByAgentId: reviewer.agentId }
    ]
  ] as const)(
    "gives the agent the words of %s, and never makes them the person's",
    async (_, message, sender) => {
      const { agents, chat, id, isIdle, messages, post } = await chatWithAnswered(message)

      const again = await post(`/v1/sessions/${chat}/prompt`, { text: "Look", messageId: id })
      expect(again.status).toBe(202)
      await waitFor(() => agents.prompts.length === 2)
      await waitFor(isIdle)

      expect(agents.prompts[1]).toEqual(agents.prompts[0])
      expect(await messages()).toMatchObject([{ messageId: id, ...sender }])
    }
  )

  it("keeps its sender while it waits behind a running answer", async () => {
    const { agents, chat, id, post, queue } = await chatWithAnswered({
      text: "Look again",
      sentByAgentId: reviewer.agentId
    })
    await post(`/v1/sessions/${chat}/prompt`, { text: "prompt until cancelled" })
    await waitFor(() => agents.prompts.length === 2)

    await post(`/v1/sessions/${chat}/prompt`, { text: "x", messageId: id, delivery: "queue" })

    expect(await queue()).toMatchObject([
      { id, text: "Look again", sentByAgentId: reviewer.agentId }
    ])
  })
})
