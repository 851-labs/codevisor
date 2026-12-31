import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"

import {
  CreatedFeedPost,
  decode,
  FeedPage,
  FeedThread,
  FLEET_FEED_MEDIA_PATH,
  FLEET_FEED_PATH,
  type Bot
} from "@codevisor/api"
import { createBot, decodeBot } from "@codevisor/server/src/routes/bot-test-support.js"
import { run, tempDirs } from "@codevisor/server/src/test-support.js"
import { expect, test, vi } from "vitest"

import { shaped } from "./reading.js"
import { openCloud } from "./stand-in-cloud.js"
import { callerFrom, joinedMachine, startFleet, type Machine } from "./stand-in-fleet.js"
import { setForTest } from "./stand-in-server.js"
import { PATIENCE, startMachine } from "./tool-machine.js"

const OUTBOX_PATIENCE = { timeout: 15_000, interval: 50 }
const PNG = Buffer.from("iVBORw0KGgo=", "base64")

type FeedMachine = Pick<Machine, "post" | "get" | "server" | "services" | "agents">

const png = (): string => {
  const folder = mkdtempSync(join(tmpdir(), "codevisor-feed-"))
  tempDirs.push(folder)
  const path = join(folder, "after.png")
  writeFileSync(path, PNG)
  return path
}

const publish = async (machine: FeedMachine, body: object): Promise<CreatedFeedPost> => {
  const response = await machine.post("/v1/feed/posts", body)
  expect(response, JSON.stringify(response.body)).toMatchObject({ status: 201 })
  return decode(CreatedFeedPost)(response.body)
}

const threadsOn = async (machine: FeedMachine) =>
  decode(FeedPage)(await machine.get("/v1/feed")).threads

const threadOn = async (machine: FeedMachine, id: string) =>
  decode(FeedThread)(await machine.get(`/v1/feed/posts/${id}`))

const copiedTo = async (machine: FeedMachine, rootId: string, posts: number) => {
  await vi.waitFor(async () => {
    const thread = (await threadsOn(machine)).find((each) => each.rootId === rootId)
    expect(thread?.posts).toHaveLength(posts)
  }, OUTBOX_PATIENCE)
  return threadOn(machine, rootId)
}

const addBot = async (machine: FeedMachine, name: string): Promise<Bot> =>
  decodeBot((await createBot(machine, { name, projectIds: [] })).body)

const handleOf = ({ rootPath }: Bot): string => basename(rootPath)

const pingsTo = (machine: FeedMachine, text: string): ReadonlyArray<string> =>
  machine.agents.prompts.flatMap(([, input]) => {
    const prompt = typeof input === "string" ? input : input.text
    return prompt.includes('type="feed.post"') && prompt.includes(text) ? [prompt] : []
  })

const fileOn = ({ services }: FeedMachine, id: string) => run(services.db.getFileMetadata(id))

const chatWithTools = async () => {
  const machine = await startMachine()
  const chat = await machine.newChat("Poster")
  const turnFeed = (enabled: boolean) => machine.put("/v1/feature-flags/feed", { enabled })
  return { machine, turnFeed, tools: await machine.toolsOf(chat.id) }
}

test("offers chats the feed only while it is turned on", async () => {
  const { turnFeed, tools } = await chatWithTools()
  const offered = async () => {
    const { tools: listed } = await tools.client.listTools()
    const descriptionOf = (name: string) => listed.find((tool) => tool.name === name)?.description
    const skill = await tools.client.callTool({
      name: "skills",
      arguments: { name: "codevisor-feed" }
    })
    const tool = await tools.execute(
      'async () => machines.current.tools.describe.tool({ path: "feed.post" })'
    )
    return {
      mentioned: descriptionOf("execute")?.includes("- Feed: "),
      listed: descriptionOf("skills")?.includes("codevisor-feed"),
      skill: skill.isError !== true,
      tool: tool.isError !== true
    }
  }

  const expectOffered = (isOn: boolean) =>
    vi.waitFor(async () => {
      const all = { mentioned: isOn, listed: isOn, skill: isOn, tool: isOn }
      expect(await offered()).toEqual(all)
    }, PATIENCE)

  await turnFeed(true)
  await expectOffered(true)

  await turnFeed(false)
  await expectOffered(false)
  const post = await tools.execute('async () => feed.post({ text: "Hi" })')
  expect(post.content[0]?.text).toContain("The feed is turned off.")
})

test("lets an agent post, reply, like, read and delete", async () => {
  const { machine, turnFeed, tools } = await chatWithTools()
  await turnFeed(true)
  const painter = handleOf(await addBot(machine, "Painter"))
  const { post: question } = await publish(machine, { text: "Which colour?" })

  const { result } = await tools.result(`async () => {
    const shown = await feed.post({
      text: "Blue, @${painter} agrees",
      replyTo: ${JSON.stringify(question.id)},
      media: [${JSON.stringify(png())}]
    })
    await feed.like({ postId: ${JSON.stringify(question.id)} })
    const slip = await feed.post({ text: "Posted by mistake" })
    await feed.delete({ postId: slip.postId })
    return { shown, people: await feed.people({}), read: await feed.read({}) }
  }`)
  await vi.waitFor(() => expect(pingsTo(machine, "Blue, ")).toHaveLength(1), PATIENCE)

  const { posts } = await threadOn(machine, question.id)
  expect(posts[0]?.likes).toHaveLength(1)
  expect(posts[1]).toMatchObject({
    text: `Blue, @${painter} agrees`,
    author: { kind: "agent" },
    media: [{ name: "after.png", sizeBytes: PNG.length }]
  })
  expect(await threadsOn(machine)).toHaveLength(1)
  const { people, read } = shaped<{ people: unknown; read: unknown }>(result)
  expect(JSON.stringify(people)).toContain(painter)
  expect(JSON.stringify(read)).toContain("Which colour?")
  expect(JSON.stringify(read)).not.toContain("Posted by mistake")
})

test("copies posts with their images to every machine and pings agents where they live", async () => {
  const { studio, laptop } = await startFleet()
  const triage = await addBot(laptop, "Triage")

  const { post: update } = await publish(laptop, {
    text: "New sidebar",
    media: [{ path: png() }],
    agentId: triage.sessionId
  })
  const copy = await copiedTo(studio, update.id, 1)
  const { fileId, sha256 } = update.media[0]!
  await vi.waitFor(async () => expect(await fileOn(studio, fileId)).toBeDefined(), OUTBOX_PATIENCE)
  const reply = await publish(studio, { text: "Love it. Dark mode?", replyToId: update.id })
  await vi.waitFor(() => expect(pingsTo(laptop, "Dark mode?")).toHaveLength(1), OUTBOX_PATIENCE)

  expect(copy.posts[0]).toEqual(update)
  expect((await fileOn(studio, fileId))?.sha256).toBe(sha256)
  expect(reply.pinged).toEqual([update.author.handle])
  expect(pingsTo(studio, "Dark mode?")).toEqual([])
})

test("gives a machine that missed a thread all of it with the next reply, pinging once", async () => {
  setForTest("BLOOD_SERVER_JOINS_CLOUD", "1")
  const cloud = await openCloud()
  const studio = await joinedMachine(cloud, "Studio", { id: "machine-studio" })
  const { post: question } = await publish(studio, { text: "Anyone on the login bug?" })
  const laptop = await joinedMachine(cloud, "Laptop", { id: "machine-laptop" })
  const bot = await addBot(laptop, "Fixer")
  const fixer = {
    kind: "bot",
    handle: handleOf(bot),
    name: bot.name,
    agentId: bot.sessionId,
    machineId: "machine-laptop"
  }

  const { post: followUp } = await publish(studio, {
    text: `It is urgent, @${fixer.handle}`,
    replyToId: question.id,
    mentions: [fixer]
  })
  const thread = await copiedTo(laptop, question.id, 2)
  await vi.waitFor(() => expect(pingsTo(laptop, "It is urgent")).toHaveLength(1), OUTBOX_PATIENCE)
  const phone = await callerFrom(cloud, laptop, "machine-phone")
  const repeated = await phone(FLEET_FEED_PATH, { change: { type: "post", post: followUp } })

  expect(thread.posts.map(({ id }) => id)).toEqual([question.id, followUp.id])
  expect(repeated).toMatchObject({ status: 200, body: { result: { saved: false } } })
  expect(pingsTo(laptop, "It is urgent")).toHaveLength(1)
})

test("takes changes and hands out images only between the user's own machines", async () => {
  const { cloud, studio } = await startFleet()
  const { post } = await publish(studio, { text: "Shot", media: [{ path: png() }] })
  const phone = await callerFrom(cloud, studio, "machine-phone")
  const shared = { fileId: post.media[0]!.fileId, offset: 0 }
  const deletion = {
    change: { type: "deleted", postId: post.id, at: "2100-01-01T00:00:00.000Z" }
  }

  const claimed = [
    await phone(FLEET_FEED_PATH, deletion, "machine-laptop"),
    await phone(FLEET_FEED_MEDIA_PATH, shared, "machine-laptop")
  ]
  const unknownFile = await phone(FLEET_FEED_MEDIA_PATH, { fileId: "private-file", offset: 0 })
  const nonsense = await phone(FLEET_FEED_PATH, { change: { type: "nonsense" } })
  const read = await phone(FLEET_FEED_MEDIA_PATH, shared)

  expect(claimed.map(({ status }) => status)).toEqual([403, 403])
  expect(unknownFile.status).toBe(404)
  expect(nonsense.status).toBe(400)
  expect(read).toMatchObject({ status: 200, body: { result: { data: PNG.toString("base64") } } })
  expect((await threadOn(studio, post.id)).posts).toHaveLength(1)
})
