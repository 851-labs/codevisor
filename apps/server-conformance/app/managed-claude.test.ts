import { mkdirSync, readdirSync } from "node:fs"
import { join } from "node:path"

import { expect, it, vi } from "vitest"

import * as claude from "../runner/claude-scripts.mjs"
import { PATIENCE, startSandbox, turnsEnded } from "./stand-in-sandbox.js"

type Sandbox = Awaited<ReturnType<typeof startSandbox>>

const TOKEN = "cloud-oauth"
const script = { turns: { "": [claude.init(), ...claude.reply("Hello")] } }

const claudeChat = (sandbox: Sandbox, more: object = {}) => {
  const chat = sandbox.chats.newChat({ harnessId: "claude-code" })
  const access = {
    kind: "agent",
    harnessId: "claude-code",
    assignmentId: chat.start["commandId"],
    cwd: sandbox.folder,
    accountId: "shared-claude",
    accessToken: TOKEN,
    ...more
  }
  chat.answers.set("agent-access", () => access)
  chat.answers.set("claude-token", () => access)
  return chat
}

const startsOf = (sandbox: Sandbox) =>
  sandbox.logOf("claude").filter(({ started }) => started !== undefined)

it("runs a Claude chat with a local pass instead of the account's token", async () => {
  const sandbox = await startSandbox({ claude: script })
  const chat = claudeChat(sandbox)
  await sandbox.send(chat, chat.start)
  await sandbox.prompt(chat, "hello")
  await turnsEnded(chat)

  const [start] = startsOf(sandbox)
  expect(start.folder).toBe(sandbox.folder)
  const pass = start.env.CLAUDE_CODE_OAUTH_TOKEN
  expect(pass).toMatch(/^[\w-]{43}$/)
  expect(JSON.stringify(sandbox.logOf("claude"))).not.toContain(TOKEN)
  expect(readdirSync(join(sandbox.data, "claude"))).toEqual(["shared-claude"])
  expect(sandbox.logOf("codex")).toEqual([])
})

it("answers Claude's requests only with a known pass, through the chat's own sign-in", async () => {
  const sandbox = await startSandbox({ claude: script })
  const chat = claudeChat(sandbox)
  await sandbox.send(chat, chat.start)
  await sandbox.prompt(chat, "hello")
  await turnsEnded(chat)
  const pass = startsOf(sandbox)[0].env.CLAUDE_CODE_OAUTH_TOKEN
  const ask = (bearer: string) =>
    fetch(`${sandbox.machine.url}/harness/claude/v1/models-unknown`, {
      headers: { authorization: `Bearer ${bearer}` }
    })

  expect((await ask("wrong")).status).toBe(401)
  expect((await ask(pass)).status).not.toBe(401)
  chat.answers.set("archive", () => ({ agentId: chat.id, archived: true }))
  expect(
    await sandbox.call("POST", `/v1/agents/${chat.id}/archive`, { callerAgentId: "x" })
  ).toMatchObject({ status: 200 })
  await vi.waitFor(async () => expect((await ask(pass)).status).toBe(401), PATIENCE)
})

it("steers a Claude chat at its next step and lets the message be withdrawn", async () => {
  const slow = [
    claude.init(),
    claude.state("running"),
    claude.began(),
    claude.text("Working"),
    { wait: 60_000 }
  ]
  const sandbox = await startSandbox({ claude: { turns: { slow, "": [] } } })
  const chat = claudeChat(sandbox)
  await sandbox.send(chat, chat.start)
  await sandbox.prompt(chat, "slow")
  await vi.waitFor(
    () =>
      expect(
        chat.events.some(({ payload }) => payload["sessionUpdate"] === "agent_message_chunk")
      ).toBe(true),
    PATIENCE
  )
  const item = {
    id: "item",
    sessionId: chat.id,
    text: "Use blue",
    createdAt: "now",
    updatedAt: "now"
  }
  chat.answers.set("prompt", () => ({ steer: { steerId: "claim", item } }))
  expect(
    await sandbox.call("POST", `/v1/sessions/${chat.id}/prompt`, {
      text: "Use blue",
      delivery: "steer"
    })
  ).toMatchObject({ body: { delivered: "steered" } })

  chat.answers.set("queue", (body) =>
    body["withdrawn"] === undefined
      ? { step: { steerId: "claim", queueItemId: "item", action: "delete" } }
      : { withdrawn: body["withdrawn"] }
  )
  expect(await sandbox.call("DELETE", `/v1/sessions/${chat.id}/queue/item`)).toMatchObject({
    status: 204
  })
  expect(chat.asked.at(-1)?.body).toMatchObject({
    action: "delete",
    id: "item",
    withdrawn: "claim"
  })
  const heard = sandbox.logOf("claude")
  expect(
    heard.filter(
      ({ method, message }) => method === "user" && JSON.stringify(message).includes("Use blue")
    )
  ).toHaveLength(1)
  expect(heard.some(({ method }) => method === "cancel_async_message")).toBe(true)
})

it("shows a Claude project's models before its first chat, without keeping the probe's pass", async () => {
  const sandbox = await startSandbox({
    claude: script,
    project: { harnessId: "claude-code", accountId: "shared-claude" }
  })
  const { body } = await sandbox.get("/v1/capabilities?harnessId=claude-code&config.model=sonnet")
  expect(body.harnesses).toMatchObject([
    {
      harness: { id: "claude-code", auth: { activeAccountId: "shared-claude" } },
      steersAtNextStep: true
    }
  ])
  const pass = startsOf(sandbox)[0].env.CLAUDE_CODE_OAUTH_TOKEN
  const answer = await fetch(`${sandbox.machine.url}/harness/claude/v1/models`, {
    headers: { authorization: `Bearer ${pass}` }
  })
  expect(answer.status).toBe(401)
  mkdirSync(join(sandbox.home, "elsewhere"))
  expect(
    (
      await sandbox.get(
        `/v1/capabilities?harnessId=claude-code&cwd=${encodeURIComponent(join(sandbox.home, "elsewhere"))}`
      )
    ).body
  ).toEqual({ harnesses: [] })
})

it("refuses a sign-in for another folder and never starts Claude there", async () => {
  const sandbox = await startSandbox({ claude: script })
  const chat = claudeChat(sandbox, { cwd: "/elsewhere" })
  chat.recovery = { start: chat.start, recap: "" }
  await sandbox.send(chat, chat.start)
  await sandbox.prompt(chat, "hello")
  await vi.waitFor(() => expect(chat.events.at(-1)?.kind).toBe("session.error"), PATIENCE)
  expect(startsOf(sandbox)).toEqual([])
})

it("reads no usage for an API key", async () => {
  const sandbox = await startSandbox({ claude: script })
  const chat = claudeChat(sandbox, { authMethod: "apiKey" })
  await sandbox.send(chat, chat.start)
  await sandbox.prompt(chat, "hello")
  await turnsEnded(chat)
  expect(startsOf(sandbox)[0].env.CLAUDE_CODE_OAUTH_TOKEN).toBeNull()
  expect((await sandbox.get(`/v1/sessions/${chat.id}/usage-limits`)).body).toMatchObject({
    state: "unavailable",
    accountId: "shared-claude",
    detail: expect.stringContaining("OAuth")
  })
})
