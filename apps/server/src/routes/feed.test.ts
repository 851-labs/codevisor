import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
  CreatedFeedPost,
  decode,
  FeedPage,
  FeedPeople,
  FeedPost,
  FeedThread,
  FLEET_FEED_MEDIA_PATH,
  FLEET_FEED_PATH
} from "@codevisor/api"
import { describe, expect, it } from "vitest"

import { jsonRequest, listSubjectEvents, run, tempDirs, waitFor } from "../test-support.js"
import { createBot, decodeBot, setUp, type Running } from "./bot-test-support.js"
import {
  invokeAs,
  laptop,
  post,
  postInvoke,
  resultOf,
  startFleet,
  studio,
  type FleetMachine
} from "./fleet-test-support.js"
import { idOf } from "./response-test-support.js"

type Machine = Pick<Running, "server" | "services" | "agents">

const send = (machine: Machine, path: string, body: unknown, method = "POST") =>
  jsonRequest(machine.server, path, { method, body: JSON.stringify(body) })

const publish = async (machine: Machine, body: unknown): Promise<CreatedFeedPost> => {
  const response = await send(machine, "/v1/feed/posts", body)
  expect(response.status).toBe(201)
  return decode(CreatedFeedPost)(response.body)
}

const feedOf = async (machine: Machine, query = "") =>
  decode(FeedPage)((await jsonRequest(machine.server, `/v1/feed${query}`)).body).threads

const threadOf = async (machine: Machine, id: string) =>
  decode(FeedThread)((await jsonRequest(machine.server, `/v1/feed/posts/${id}`)).body)

const addBot = async (machine: Machine, name: string) =>
  decodeBot((await createBot(machine, { name, projectIds: [] })).body)

const addAgent = async ({ services }: Machine, project: string, id: string) => {
  const { id: projectId } = await run(
    services.db.createProject({ folderPath: join(tmpdir(), project) })
  )
  const chat = { projectId, harnessId: "codex", title: project }
  const { workspace, session } = await run(
    services.db.createWorkspaceWithSession({
      workspace: { id, projectId, name: project, hasCustomName: false },
      session: chat
    })
  )
  return { chatId: session.id, handle: workspace.handle }
}

const promptsTo = (machine: Machine, text: string): ReadonlyArray<string> =>
  machine.agents.prompts.flatMap(([, input]) => {
    const prompt = typeof input === "string" ? input : input.text
    return prompt.includes('type="feed.post"') && prompt.includes(text) ? [prompt] : []
  })

const pinged = async (machine: Machine, text: string): Promise<string> => {
  await waitFor(() => promptsTo(machine, text).length > 0)
  return promptsTo(machine, text)[0]!
}

const THREE_BY_TWO =
  "iVBORw0KGgoAAAANSUhEUgAAAAMAAAACCAAAAAC4HznGAAAAD0lEQVR42mP4//8/AxADABfwBfs675IEAAAAAElFTkSuQmCC"

const png = (): string => {
  const folder = mkdtempSync(join(tmpdir(), "codevisor-feed-"))
  tempDirs.push(folder)
  const path = join(folder, "after.png")
  writeFileSync(path, Buffer.from(THREE_BY_TWO, "base64"))
  return path
}

const change = (value: unknown) => ({
  path: FLEET_FEED_PATH,
  args: { change: value },
  origin: { machineId: laptop.id, machineName: laptop.name }
})

const read = (fileId: string) => ({
  path: FLEET_FEED_MEDIA_PATH,
  args: { fileId, offset: 0 },
  origin: { machineId: laptop.id, machineName: laptop.name }
})

const copied = async (machine: FleetMachine, rootId: string, posts: number) => {
  await waitFor(async () =>
    (await feedOf(machine)).some(
      (thread) => thread.rootId === rootId && thread.posts.length === posts
    )
  )
  return threadOf(machine, rootId)
}

describe("the feed on one machine", () => {
  it("pings only the agents a user's post mentions", async () => {
    const running = await setUp()
    const scout = await addBot(running, "Scout")
    const macro = await addBot(running, "Macro")

    await publish(running, { text: "Nice week, everyone" })
    const created = await publish(running, { text: "@scout is the build green? cc @nobody" })
    const prompt = await pinged(running, "is the build green?")

    expect(created.pinged).toEqual(["scout"])
    expect(created.unknownMentions).toEqual(["nobody"])
    expect(prompt).toContain(`postId="${created.post.id}" from="user"`)
    expect(prompt).toContain("The user mentioned you in a feed post:")
    expect(promptsTo(running, "Nice week")).toEqual([])
    const queuedFor = async (chatId: string) =>
      listSubjectEvents(running.services, chatId).filter((event) =>
        JSON.stringify(event.payload).includes("feed.post")
      ).length
    expect(await queuedFor(scout.sessionId)).toBeGreaterThan(0)
    expect(await queuedFor(macro.sessionId)).toBe(0)
  })

  it("pings a post's author when someone replies, and never the one who wrote the reply", async () => {
    const running = await setUp()
    const scout = await addBot(running, "Scout")
    const { post: update } = await publish(running, {
      text: "Login is fixed",
      agentId: scout.sessionId
    })

    const question = await publish(running, { text: "On iPhone too?", replyToId: update.id })
    const prompt = await pinged(running, "On iPhone too?")
    const answer = await publish(running, {
      text: "Yes, both",
      replyToId: question.post.id,
      agentId: scout.sessionId
    })

    expect(update.author).toMatchObject({ kind: "bot", handle: "scout", botId: scout.id })
    expect(question.pinged).toEqual(["scout"])
    expect(prompt).toContain('The user replied in the feed to @scout\'s post "Login is fixed":')
    expect(answer.pinged).toEqual(["user"])
    expect(promptsTo(running, "Yes, both")).toEqual([])
    expect((await threadOf(running, answer.post.id)).posts.map(({ text }) => text)).toEqual([
      "Login is fixed",
      "On iPhone too?",
      "Yes, both"
    ])
  })

  it("tells everyone mentioned earlier in a thread about a reply, except the one who wrote it", async () => {
    const running = await setUp()
    const scout = await addBot(running, "Scout")
    const macro = await addBot(running, "Macro")
    const { post: question } = await publish(running, { text: "@scout is the build green?" })
    await publish(running, { text: "@macro can you check too?", replyToId: question.id })

    const followUp = await publish(running, { text: "It has to ship", replyToId: question.id })
    const answer = await publish(running, {
      text: "Green again",
      replyToId: followUp.post.id,
      agentId: scout.sessionId
    })
    const elsewhere = await publish(running, { text: "Lunch" })
    await waitFor(() => promptsTo(running, "Green again").length > 0)

    expect(followUp.pinged).toEqual(["scout", "macro"])
    expect(answer.pinged).toEqual(["user", "macro"])
    expect(elsewhere.pinged).toEqual([])
    const heard = (chatId: string, text: string) =>
      listSubjectEvents(running.services, chatId).some((event) =>
        JSON.stringify(event.payload).includes(text)
      )
    expect(heard(scout.sessionId, "It has to ship")).toBe(true)
    expect(heard(macro.sessionId, "It has to ship")).toBe(true)
    expect(heard(macro.sessionId, "Green again")).toBe(true)
  })

  it("sends a reply to the agent that started the author, once the author is archived", async () => {
    const running = await setUp()
    await running.addProject("api-project", "api")
    const lead = await addBot(running, "Lead")
    const helper = idOf(
      (
        await send(running, "/v1/sessions", {
          projectId: "api-project",
          harnessId: "codex",
          createdByAgentId: lead.sessionId
        })
      ).body
    )
    const { post: update } = await publish(running, { text: "Icons are in", agentId: helper })
    await run(running.services.db.archiveSession(helper))

    await publish(running, { text: "Make them bigger", replyToId: update.id })
    await pinged(running, "Make them bigger")

    const received = listSubjectEvents(running.services, lead.sessionId).some((event) =>
      JSON.stringify(event.payload).includes("Make them bigger")
    )
    expect(received).toBe(true)
  })

  it("refuses an agent's long posts, and empty and non-visual ones, and says why", async () => {
    const running = await setUp()
    const { sessionId: agentId } = await addBot(running, "Scout")
    const notes = png().replace("after.png", "notes.txt")
    writeFileSync(notes, "notes")

    const refusals = await Promise.all(
      [
        { text: "😀".repeat(281), agentId },
        { text: "  " },
        { text: "Notes", media: [{ path: notes }] },
        { text: "Shot", media: [{ path: "after.png" }] },
        { text: "Shots", media: Array.from({ length: 5 }, () => ({ path: png() })) }
      ].map((body) => send(running, "/v1/feed/posts", body))
    )
    const atTheLimit = await publish(running, { text: "😀".repeat(280), agentId })

    expect(refusals.map(({ status }) => status)).toEqual([422, 422, 422, 422, 422])
    expect(refusals.map(({ body }) => JSON.stringify(body))).toEqual([
      expect.stringContaining("281 characters and a post can have 280"),
      expect.stringContaining("needs text, an image or a video"),
      expect.stringContaining("notes.txt isn't an image or a video"),
      expect.stringContaining("must be absolute"),
      expect.stringContaining("at most 4")
    ])
    expect((await feedOf(running)).map(({ rootId }) => rootId)).toEqual([atTheLimit.post.id])
  })

  it("says how large a picture is shown, so a post has its shape before the picture is there", async () => {
    const running = await setUp()
    const { post: shot } = await publish(running, { text: "Shot", media: [{ path: png() }] })

    expect((await threadOf(running, shot.id)).posts[0]?.media).toMatchObject([
      { name: "after.png", width: 3, height: 2 }
    ])
  })

  it("lets the user write as much as they want", async () => {
    const running = await setUp()
    const text = "A long story. ".repeat(500).trim()

    const { post: story } = await publish(running, { text })

    expect(story.text).toBe(text)
    expect((await threadOf(running, story.id)).posts.map((shown) => shown.text)).toEqual([text])
  })

  it("lets the user delete anything and an agent only its own posts", async () => {
    const running = await setUp()
    const scout = await addBot(running, "Scout")
    const macro = await addBot(running, "Macro")
    const { post: update } = await publish(running, { text: "Done", agentId: scout.sessionId })
    const remove = (query: string) =>
      jsonRequest(running.server, `/v1/feed/posts/${update.id}${query}`, { method: "DELETE" })

    const byAnother = await remove(`?agentId=${macro.sessionId}`)
    const byTheUser = await remove("")

    expect([byAnother.status, byTheUser.status]).toEqual([403, 204])
    expect(await feedOf(running)).toEqual([])
  })

  it("tells apart agents whose workspaces have the same name in two projects", async () => {
    const running = await setUp()
    const shop = await addAgent(running, "shop", "7a5dff8c-3bf0-45f6-8ada-bbe800000001")
    const blog = await addAgent(running, "blog", "9651f972-80a8-4241-a51a-d51c00000001")
    const blogHandle = `${blog.handle}-${blog.chatId.slice(-4).toLowerCase()}`

    const toShop = await publish(running, { text: `@${shop.handle} ship it` })
    const toBlog = await publish(running, { text: `@${blogHandle} ship it` })

    expect(blog.handle).toBe(shop.handle)
    expect(toShop.post.mentions.map(({ agentId }) => agentId)).toEqual([shop.chatId])
    expect(toBlog.post.mentions.map(({ agentId }) => agentId)).toEqual([blog.chatId])
  })

  it("offers bots to mention, and likes a post without interrupting its author", async () => {
    const running = await setUp()
    const scout = await addBot(running, "Scout")
    const { post: update } = await publish(running, { text: "Done", agentId: scout.sessionId })
    const promptsBefore = running.agents.prompts.length

    const liked = await send(running, `/v1/feed/posts/${update.id}/like`, { liked: true }, "PUT")
    const people = await jsonRequest(running.server, "/v1/feed/people?query=sco")

    expect(decode(FeedPost)(liked.body).likes.map(({ kind }) => kind)).toEqual(["user"])
    expect(decode(FeedPeople)(people.body).people.map(({ handle }) => handle)).toEqual(["scout"])
    expect(running.agents.prompts.length).toBe(promptsBefore)
  })
})

describe("the feed across machines", () => {
  it("copies posts with their images to every machine and pings agents where they live", async () => {
    const { home, remote } = await startFleet()
    const triage = await addBot(remote, "Triage")

    const { post: update } = await publish(remote, {
      text: "New sidebar",
      media: [{ path: png() }],
      agentId: triage.sessionId
    })
    const copy = await copied(home, update.id, 1)
    const fileId = update.media[0]!.fileId
    await waitFor(async () => (await run(home.services.db.getFileMetadata(fileId))) !== undefined)
    const reply = await publish(home, { text: "Love it. Dark mode?", replyToId: update.id })
    const prompt = await pinged(remote, "Dark mode?")

    expect(copy.posts[0]).toEqual(update)
    expect((await run(home.services.db.getFileMetadata(fileId)))?.sha256).toBe(
      update.media[0]!.sha256
    )
    expect(reply.pinged).toEqual(["triage"])
    expect(prompt).toContain("Dark mode?")
    expect(promptsTo(home, "Dark mode?")).toEqual([])
  })

  it("gives a machine that missed a thread all of it with the next reply, pinging once a post", async () => {
    const { home, remote } = await startFleet()
    const triage = await addBot(remote, "Triage")
    const question: FeedPost = {
      id: "question",
      rootId: "question",
      machineId: studio.id,
      author: { kind: "user", handle: "user", name: "You" },
      text: "Anyone on the login bug?",
      media: [],
      mentions: [
        {
          kind: "bot",
          handle: "triage",
          name: "Triage",
          agentId: triage.sessionId,
          machineId: laptop.id
        }
      ],
      likes: [],
      createdAt: "2100-01-01T00:00:00.000Z"
    }
    await run(home.services.db.recordFeedPost(question))

    const { post: followUp } = await publish(home, { text: "It is urgent", replyToId: "question" })
    const thread = await copied(remote, "question", 2)
    const asked = "mentioned you in a feed post:\n\nAnyone on the login bug?"
    await pinged(remote, asked)
    await pinged(remote, "It is urgent")
    const repeated = await invokeAs(studio, remote, {
      path: FLEET_FEED_PATH,
      args: { change: { type: "post", post: question } },
      origin: { machineId: studio.id, machineName: studio.name }
    })

    expect(thread.posts.map(({ id }) => id)).toEqual(["question", followUp.id])
    expect(resultOf(repeated.body)).toEqual({ saved: false })
    expect(promptsTo(remote, asked)).toHaveLength(1)
    expect(promptsTo(remote, "It is urgent")).toHaveLength(1)
  })

  it("takes changes and hands out images only between the user's own machines", async () => {
    const { home } = await startFleet()
    const deletion = change({ type: "deleted", postId: "x", at: "2100-01-01T00:00:00.000Z" })
    const upload = await post(home, "/v1/feed/posts", { text: "Shot", media: [{ path: png() }] })
    const shared = decode(CreatedFeedPost)(upload.body).post.media[0]!.fileId

    const answers = await Promise.all([
      postInvoke(home.server.url, deletion),
      postInvoke(home.server.url, read(shared)),
      invokeAs(laptop, home, read("private-file")),
      invokeAs(laptop, home, change({ type: "nonsense" })),
      invokeAs(laptop, home, read(shared))
    ])

    expect(answers.map(({ status }) => status)).toEqual([403, 403, 404, 400, 200])
  })
})
