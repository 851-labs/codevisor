import { mkdtempSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import {
  CreatedFeedPost,
  decode,
  FeedPage,
  FLEET_FEED_PATH,
  type CreateFeedPostRequest
} from "@codevisor/api"
import { tempDirs } from "@codevisor/server/src/test-support.js"
import { expect, it, vi } from "vitest"

import { endless } from "../runner/codex-scripts.mjs"
import { shaped } from "./reading.js"
import { newApp } from "./stand-in-cloud.js"
import { storedFiles } from "./stand-in-files.js"
import { cloudSummary, joinedLaptop } from "./stand-in-pair.js"
import { ENVIRONMENT_PATH, greeting, PATIENCE, startSandbox, toolsOf } from "./stand-in-sandbox.js"
import type { Answer } from "./tool-machine.js"

const PNG = Buffer.from("iVBORw0KGgo=", "base64")
const WORKSPACE = "9651f972-80a8-4241-a51a-d51ceada3f6b"

const said = (answer: unknown): string => shaped<Answer>(answer).content[0]?.text ?? ""

const feedSandbox = async (isOn: boolean) => {
  const cloudSide = { isOn }
  const flag = () => ({
    key: "feed",
    value: cloudSide.isOn,
    timestamp: { wallMs: cloudSide.isOn ? 1 : 2, counter: 0, deviceId: "laptop" }
  })
  const environment = () => ({
    namespaces: [
      { namespace: "mcps", entries: [] },
      { namespace: "plugin-accounts", entries: [] },
      { namespace: "feature-flags", entries: [flag()] }
    ]
  })
  const sandbox = await startSandbox({
    codex: greeting({ long: endless }),
    prepare: (_base, cloud) => {
      cloud.answers.unshift(({ path }) =>
        path === ENVIRONMENT_PATH ? { value: environment() } : undefined
      )
    }
  })
  const chat = sandbox.chats.newChat()
  chat.answers.set("plugins", () => [])
  sandbox.chats.project.set("navigation", () => [
    cloudSummary(chat, sandbox.project.id, {
      workspaceId: WORKSPACE,
      serverId: sandbox.deviceId
    })
  ])
  const setFeed = async (next: boolean) => {
    cloudSide.isOn = next
    await sandbox.get("/v1/mcps")
  }
  await sandbox.get("/v1/mcps")
  return { sandbox, chat, setFeed }
}

const png = (): string => {
  const folder = mkdtempSync("/tmp/cvs-feed-")
  tempDirs.push(folder)
  const path = join(folder, "shot.png")
  writeFileSync(path, PNG)
  return path
}

type Asking = (path: string) => Promise<unknown>

const textsOn = async (get: Asking): Promise<ReadonlyArray<string>> => {
  const { threads } = decode(FeedPage)(await get("/v1/feed"))
  return threads.flatMap(({ posts }) => posts.map(({ text }) => text))
}

it("offers its chats the feed only while the user's switch is on", async () => {
  const { sandbox, chat, setFeed } = await feedSandbox(true)
  const tools = await toolsOf(sandbox, chat)
  const { tools: offered } = await tools.client.listTools()
  const description = (name: string) => offered.find((tool) => tool.name === name)?.description
  expect(description("execute")).toContain("- Feed: ")
  expect(description("skills")).toContain("codevisor-feed")

  const look = `async () => ({
    found: (await machines.current.tools.search({ query: "feed post", limit: 20 })).items.map(({ path }) => path),
    tool: await machines.current.tools.describe.tool({ path: "feed.post" }).then(({ name }) => name, () => "none")
  })`
  const guide = async () =>
    said(await tools.client.callTool({ name: "skills", arguments: { name: "codevisor-feed" } }))
  expect((await tools.result(look)).result).toMatchObject({
    found: expect.arrayContaining([expect.stringContaining("feed.post")]),
    tool: "feed.post"
  })
  expect(await guide()).toContain("feed.post")
  expect(JSON.stringify((await sandbox.get("/v1/composer-skills")).body)).toContain(
    "codevisor-feed"
  )

  const { result } = await tools.result(`async () => {
    const { postId } = await feed.post({ text: "Tests pass" })
    return { postId, read: await feed.read({ postId }) }
  }`)
  expect(result).toMatchObject({
    read: {
      posts: [{ text: "Tests pass", from: { kind: "agent", agentId: chat.id.toLowerCase() } }]
    }
  })

  await setFeed(false)
  const off = shaped<{ found: ReadonlyArray<string>; tool: string }>(
    (await tools.result(look)).result
  )
  expect(off.found.filter((path) => path.includes("feed."))).toEqual([])
  expect(off.tool).toBe("none")
  expect(await guide()).toContain("No skill named")
  expect(said(await tools.execute('async () => feed.post({ text: "Hi" })'))).toContain(
    "The feed is turned off."
  )
})

it("shares posts with the user's machines and steers their replies into the cloud chat", async () => {
  const { sandbox, chat } = await feedSandbox(true)
  const { stored } = storedFiles(sandbox)
  const laptop = await joinedLaptop(sandbox)
  chat.answers.set("prompt", () => ({ accepted: true }))
  const post = async (body: CreateFeedPostRequest) => {
    const answer = await laptop.post("/v1/feed/posts", body)
    expect(answer, JSON.stringify(answer.body)).toMatchObject({ status: 201 })
    return decode(CreatedFeedPost)(answer.body)
  }

  const first = await sandbox.call("POST", "/v1/feed/posts", {
    text: "Tests pass",
    agentId: chat.id
  })
  expect(first, JSON.stringify(first.body)).toMatchObject({ status: 201 })
  await vi.waitFor(async () => {
    expect(await textsOn(laptop.get)).toEqual(["Tests pass"])
  }, PATIENCE)

  const { id, author } = decode(CreatedFeedPost)(first.body).post
  const { post: reply, pinged } = await post({
    text: "On iPhone too?",
    replyToId: id,
    media: [{ path: png() }]
  })
  expect(pinged).toEqual([author.handle])

  const told = await vi.waitFor(() => {
    const prompt = chat.asked.find(({ action }) => action === "prompt")
    expect(prompt).toBeDefined()
    return prompt!
  }, PATIENCE)
  expect(told).toMatchObject({
    query: "?event=1",
    body: {
      messageId: `feed-${reply.id}`,
      delivery: "steer",
      text: expect.stringContaining("On iPhone too?"),
      attachments: [
        { name: "shot.png", mimeType: "image/png", sizeBytes: PNG.length, kind: "image" }
      ]
    }
  })
  const [attachment] = shaped<ReadonlyArray<{ fileId: string }>>(told.body["attachments"])
  expect([...stored.keys()]).toContain(attachment?.fileId)
  expect(await textsOn(async (path) => (await sandbox.get(path)).body)).toEqual([
    "Tests pass",
    "On iPhone too?"
  ])

  await sandbox.send(chat, chat.start)
  await sandbox.prompt(chat, "long")
  await vi.waitFor(() => {
    expect(chat.events.some(({ payload }) => payload["toolCallId"] === "c1")).toBe(true)
  }, PATIENCE)
  await post({ text: "And on iPad?", replyToId: id })
  await vi.waitFor(() => {
    const steered = chat.asked.filter(({ action }) => action === "prompt")[1]
    expect(steered?.query).toMatch(/^\?event=1&steerTurn=[0-9a-f-]{36}$/)
  }, PATIENCE)

  const tools = await laptop.toolsOf((await laptop.newChat("Visitor")).id)
  const elsewhere = await tools.execute(
    'async () => (await machines.get("Box")).tools.feed.post({ text: "From afar" })'
  )
  expect(said(elsewhere)).toContain("requires a local chat")
})

it("takes no posts from strangers and leaves the switch to Cloud", async () => {
  const { sandbox } = await feedSandbox(true)
  const channel = sandbox.cloud.open(newApp({ kind: "machine" }), sandbox.deviceId, "gateway", {})
  const call = {
    path: FLEET_FEED_PATH,
    args: { change: { type: "deleted", postId: "one", at: "2026-12-31T00:00:00.000Z" } },
    origin: { machineId: "machine-laptop", machineName: "Laptop" }
  }
  channel.send({ kind: "chunk", data: JSON.stringify(call) })
  channel.send({ kind: "end" })
  const end = await vi.waitFor(
    () => channel.values.find(({ kind }) => kind === "end") ?? expect.fail("no answer"),
    PATIENCE
  )
  expect(end["status"]).toBe(403)

  expect(await sandbox.call("PUT", "/v1/feature-flags/feed", { enabled: false })).toMatchObject({
    status: 403
  })
})
