import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import type { TranscriptItem, TranscriptPage } from "@codevisor/api"
import {
  detailPage,
  detailWindow,
  textResourceForEntry,
  type DetailEntry
} from "@codevisor/chat-store"
import { chatAddress, chatCipher, toBase64Url } from "@codevisor/cloud-crypto/chat-cipher"
import { gitBranchDiffTotals, runGit } from "@codevisor/worktrees"
import { expect, it, onTestFinished, vi } from "vitest"

import { ensureAgentCheckout } from "./agent-checkout.js"
import { openChatBindings } from "./chat-bindings.js"
import { gitIdentity } from "./managed-work.js"
import { agentBranchDiff, readAgentItem, searchAgentTranscript } from "./runner-debug.js"
import { sessionRequest } from "./session-routes.js"

const agentId = "AA000000-0000-4000-8000-000000000001"
const createdAt = "2026-12-21T12:00:00.000Z"
const root = "/api/machine/sessions/" + agentId + "/"

type Reply = (action: string, query: URLSearchParams) => unknown

const cloud = async (reply: Reply) => {
  const key = new Uint8Array(32).fill(1)
  const cipher = await chatCipher(key)
  return sessionRequest({
    api: () => "https://cloud.example",
    apiKey: "runner",
    keyFor: () => toBase64Url(key),
    fetch: async (input, init) => {
      const request = new Request(input, init)
      const { pathname, searchParams } = new URL(request.url)
      if (request.method !== "GET" || !pathname.startsWith(root))
        return Response.json({ error: "Unknown session" }, { status: 404 })

      const answer = reply(pathname.slice(root.length), searchParams)
      if (answer instanceof Response) return answer
      const sealed = await cipher.seal(
        chatAddress(agentId, "session", pathname),
        JSON.stringify(answer)
      )
      return Response.json({ sealed })
    }
  })
}

const message = (sequence: number): TranscriptItem => ({
  id: "row-" + String(sequence),
  sessionId: agentId,
  sequence,
  role: "user",
  text: "Message " + String(sequence),
  createdAt,
  updatedAt: createdAt,
  revision: 1,
  isGenerating: false,
  hasDetails: false
})

const history = (rows: readonly TranscriptItem[], query: URLSearchParams): TranscriptPage => {
  const before = Number(query.get("before") ?? Infinity)
  const limit = Number(query.get("limit") ?? 32)
  const available = rows.filter((row) => row.sequence < before)
  const items = available.slice(-limit)
  const hasMore = available.length > items.length
  return {
    items,
    hasMore,
    ...(hasMore && { nextBefore: String(items[0]!.sequence) }),
    hasNewer: query.has("before"),
    stateUpdates: [],
    setupActivities: [],
    eventCursor: 42
  }
}

it("resumes a capped search across older pages without repeating hits when a new message arrives", async () => {
  const rows = Array.from({ length: 200 }, (_, index) => message(index))
  const request = await cloud((action, query) => {
    if (action === "transcript") return history(rows, query)
    throw new Error(action)
  })

  const first = await searchAgentTranscript(request, agentId, { last: 1 })
  expect(first.items.map((hit) => hit.snippet)).toEqual(["Message 199"])
  rows.push(message(200))
  const continued = await searchAgentTranscript(request, agentId, { next: first.next })
  expect(continued.items).toHaveLength(20)
  expect(continued.items[0]?.snippet).toBe("Message 198")
  expect(continued.items.at(-1)?.snippet).toBe("Message 179")

  const capped = await searchAgentTranscript(request, agentId, { last: 500 })
  expect(capped.items).toHaveLength(200)
  const tail = await searchAgentTranscript(request, agentId, { next: capped.next })
  expect(tail.items.map((hit) => hit.snippet)).toEqual(["Message 0"])
  expect(tail.next).toBeUndefined()
})

const turn: TranscriptItem = {
  ...message(1),
  id: "turn:1",
  role: "assistant",
  hasDetails: true,
  text: "Reply"
}
const parent: DetailEntry = {
  key: "tool:parent",
  position: 1,
  revision: 2,
  payload: {
    sessionUpdate: "tool_call",
    title: "Check build",
    toolCallId: "parent",
    rawInput: { target: "runner" },
    rawOutput: "One check failed"
  }
}
const childKey = "tool:test/a+b&c"
const input = ['{"command":"bun ', 'test"}']
const output = ["x".repeat(100) + " FAI", "LED " + "y".repeat(100)]
const child: DetailEntry = {
  key: childKey,
  position: 3,
  revision: 4,
  payload: {
    sessionUpdate: "tool_call_update",
    kind: "execute",
    title: "Run tests",
    status: "failed",
    parentToolCallId: "parent",
    rawOutput: "x".repeat(40),
    detailResource: {
      itemId: turn.id,
      entryKey: childKey,
      fields: [
        { name: "rawInput", encoding: "json", sizeBytes: input.join("").length, revision: 4 },
        { name: "rawOutput", encoding: "text", sizeBytes: output.join("").length, revision: 4 }
      ]
    }
  }
}
const reply: DetailEntry = {
  key: "message::answer",
  position: 4,
  revision: 5,
  payload: { sessionUpdate: "agent_message_patch", text: "Reply" }
}
const plan: DetailEntry = {
  key: "plan",
  position: 5,
  revision: 6,
  payload: { sessionUpdate: "plan" }
}

const details = (query: URLSearchParams) => {
  const base = { itemId: turn.id, revision: 6, eventCursor: 42 }
  const after = query.get("after")
  if (!after) return { ...base, entries: [parent], nextAfter: "more+/=" }
  if (after !== "more+/=") throw new Error("Unexpected details cursor")
  const window = detailWindow([child, reply, plan], { position: 1, key: parent.key })
  return { ...base, ...detailPage(window, [parent], true) }
}

const toolBody = (query: URLSearchParams) => {
  if (query.get("key") !== childKey) throw new Error("Unknown entry")
  const field = query.get("field")
  const position = Number(query.get("position"))
  const chunks = field === "rawInput" ? input : output
  return {
    revision: 4,
    encoding: field === "rawInput" ? "json" : "text",
    position,
    text: chunks[position],
    ...(position === 0 && { nextPosition: 1 })
  }
}

const transcript = async () => {
  const event: TranscriptItem = { ...message(0), text: "Job finished", origin: "event" }
  const newer = Array.from({ length: 16 }, (_, index) => message(index + 2))
  return cloud((action, query) => {
    if (action === "transcript") return history([event, turn, ...newer], query)
    if (action === "transcript/turn%3A1/details") return details(query)
    if (action === "transcript/turn%3A1/body") return toolBody(query)
    throw new Error(action)
  })
}

it("finds older detail records newest first and keeps the complete parent behind a repeated header", async () => {
  const request = await transcript()
  const filters = { kinds: "assistant, tool, event", last: 2 }
  const first = await searchAgentTranscript(request, agentId, filters)
  expect(first.items.map((hit) => hit.itemId)).toEqual([
    "turn:1:message::answer",
    "turn:1:" + childKey
  ])
  const rest = await searchAgentTranscript(request, agentId, { ...filters, next: first.next })
  expect(rest.items.map((hit) => hit.kind)).toEqual(["tool", "event"])
  expect(rest.next).toBeUndefined()

  const itemId = rest.items[0]!.itemId
  expect(await readAgentItem(request, agentId, { itemId })).toMatchObject({
    kind: "tool",
    tool: "Check build",
    input: { target: "runner" },
    output: "One check failed"
  })
  await expect(readAgentItem(request, agentId, { itemId: "turn:1:plan" })).rejects.toMatchObject({
    status: 404
  })
})

it("matches tool kind and text across chunks and reads complete JSON input and text output", async () => {
  const request = await transcript()
  const hits = await searchAgentTranscript(request, agentId, { tool: "EXEC", query: "failed" })
  expect(hits.items).toEqual([
    {
      kind: "tool",
      tool: "Run tests",
      at: createdAt,
      itemId: "turn:1:" + childKey,
      snippet: "…" + "x".repeat(79) + " FAILED " + "y".repeat(79) + "…"
    }
  ])
  const itemId = hits.items[0]!.itemId
  expect(await readAgentItem(request, agentId, { itemId })).toEqual({
    itemId,
    kind: "tool",
    tool: "Run tests",
    status: "failed",
    at: createdAt,
    input: { command: "bun test" },
    output: output.join("")
  })
})

it("searches and reads text beyond the rendered message preview", async () => {
  const text = "Please review the runner"
  const metadata = { revision: 2, textLength: text.length, payload: "{}" }
  const textResource = textResourceForEntry("row-0", "message::question", metadata, 1)
  const row = { ...message(0), text: "Please review", textResource }
  const request = await cloud((action, query) => {
    if (action === "transcript") return history([row], query)
    if (action === "transcript/row-0/body" && query.get("field") === "text")
      return { text, revision: 2, position: 0, encoding: "text" }
    throw new Error(action)
  })

  const hits = await searchAgentTranscript(request, agentId, { query: "RUNNER" })
  const itemId = hits.items[0]!.itemId
  expect(await readAgentItem(request, agentId, { itemId })).toEqual({
    itemId: "row-0",
    at: createdAt,
    kind: "user",
    text
  })
})

it("stops a cancelled search before requesting another page", async () => {
  const controller = new AbortController()
  const request = await cloud((_action, query) => {
    if (query.has("before")) throw new Error("Read past cancellation")
    const rows = Array.from({ length: 17 }, (_, index) => message(index))
    controller.abort(new Error("Search cancelled"))
    return history(rows, query)
  })
  await expect(searchAgentTranscript(request, agentId, {}, controller.signal)).rejects.toThrow(
    "Search cancelled"
  )
})

it.each([
  { last: 0 },
  { last: 1.5 },
  { kinds: "user,thought" },
  { next: "invalid" },
  { next: Buffer.from('{"skip":-1}').toString("base64url") }
])("rejects invalid search arguments %j", async (args) => {
  await expect(searchAgentTranscript(await transcript(), agentId, args)).rejects.toMatchObject({
    status: 400
  })
})

const directory = async () => {
  const dir = await mkdtemp(join(tmpdir(), "runner-debug-"))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  return dir
}

const assignment = (cwd: string) =>
  cloud((action) => {
    if (action !== "controls") throw new Error(action)
    return {
      start: { type: "start", commandId: "current", harnessId: "codex", cwd },
      hasHistory: true,
      modeId: null,
      goal: null
    }
  })

it("counts a shared child's changes in its assigned worktree even with a stale root binding", async () => {
  vi.stubEnv("GIT_CONFIG_GLOBAL", "/dev/null")
  vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1")
  const dir = await directory()
  const repo = join(dir, "repo")
  await mkdir(repo)
  await runGit("init", ["init", "-b", "main"], repo)
  await writeFile(join(repo, "tracked.txt"), "original\n")
  await runGit("add", ["add", "tracked.txt"], repo)
  await runGit("commit", ["commit", "-m", "base"], repo, gitIdentity())
  const owner = "BB000000-0000-4000-8000-000000000002"
  const worktree = repo + "-worktrees/" + owner
  await ensureAgentCheckout(repo, owner, worktree)
  await writeFile(join(worktree, "tracked.txt"), "one\ntwo\n")
  const bindings = openChatBindings(dir)
  bindings.set(agentId, { harnessId: "codex", cwd: repo, assignmentId: "stale" })

  const request = await assignment(worktree)
  expect(await agentBranchDiff(request, agentId, bindings, { gitBranchDiffTotals })).toEqual({
    added: 2,
    removed: 1
  })
})

it("returns null for a non-Git checkout and propagates a rejected assignment", async () => {
  const dir = await directory()
  const bindings = openChatBindings(dir)
  const request = await assignment(dir)
  expect(await agentBranchDiff(request, agentId, bindings, { gitBranchDiffTotals })).toBeNull()

  const denied = await cloud(() => Response.json({ error: "No such chat" }, { status: 404 }))
  await expect(
    agentBranchDiff(denied, agentId, bindings, { gitBranchDiffTotals })
  ).rejects.toMatchObject({
    status: 404,
    message: "No such chat"
  })
})
