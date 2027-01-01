import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { expect, it, onTestFinished } from "vitest"

import { agentGateway } from "./agent-gateway.js"

it("tells another machine the limit of the chat that starts an agent there", async () => {
  const sent: unknown[] = []
  const other = { deviceId: "mac", publicKey: "key", serverId: "mac", name: "Mac" }
  const dataDir = await mkdtemp(join(tmpdir(), "runner-limits-"))
  onTestFinished(() => rm(dataDir, { recursive: true, force: true }))
  const gateway = await agentGateway({
    dataDir,
    root: join(dataDir, "project"),
    request: async () => undefined,
    install: async () => undefined,
    starterOf: (chatId) =>
      chatId === "first"
        ? { harnessId: "codex", configSelections: { model: "a", mode: "read-only" } }
        : undefined,
    cloud: {
      machines: () => [{ ...other, online: true, lastSeenAt: "now" }],
      request: async (_deviceId, body) => {
        sent.push(JSON.parse(body).args)
        return { status: 200, body: JSON.stringify({ result: {} }) }
      }
    }
  })
  onTestFinished(gateway.close)
  const order = { title: "Build", prompt: "Build it", checkout: "worktree" }
  const code = `async () => {
    const order = ${JSON.stringify(order)}
    await agents.start({ ...order, harness: "codex", machine: "Mac" })
    const callerDefaults = { harness: "codex", configSelections: { mode: "agent-full-access" } }
    await agents.start({ ...order, harness: "claude-code", machine: "Mac", callerDefaults })
  }`

  const { url, bearerToken } = gateway.tools("first")
  const answer = await fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${bearerToken}`
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "execute", arguments: { description: "Start", code } }
    })
  })
  await answer.text()

  expect(sent).toEqual([
    {
      ...order,
      harness: "codex",
      callerDefaults: { harness: "codex", configSelections: { mode: "read-only" } }
    },
    {
      ...order,
      harness: "claude-code",
      callerDefaults: { harness: "codex", configSelections: { mode: "access:ask" } }
    }
  ])
})
