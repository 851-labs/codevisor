import { randomUUID } from "node:crypto"

import {
  CreatedFeedPost,
  decode,
  FeedPage,
  FLEET_FEED_PATH,
  type FeedPost,
  type NavigationSnapshot
} from "@codevisor/api"
import type { ChatNotice } from "@codevisor/runner/standalone"
import { afterEach, describe, expect, it, vi } from "vitest"

import { snapshot, withFlags } from "./managed-plugin-test-support.js"
import { managed } from "./managed-server-test-support.js"

const FLAG_RECHECK_MS = 30_000
const laptop = {
  deviceId: "laptop-device",
  publicKey: "laptop-key",
  serverId: "laptop",
  name: "Laptop",
  online: true,
  lastSeenAt: "2026-12-30T00:00:00.000Z"
}
const laptopPeer = {
  kind: "machine" as const,
  deviceId: laptop.deviceId,
  publicKey: laptop.publicKey
}
const running = new AbortController().signal

const sandbox = async (feedIsOn: () => boolean) => {
  const notified = Promise.withResolvers<{ chatId: string; notice: ChatNotice }>()
  const machine = await managed(() => withFlags(snapshot([]), { feed: feedIsOn() }), {
    machines: [laptop],
    notifyChat: async (chatId, notice) => notified.resolve({ chatId, notice })
  })
  await machine.routes.connected()
  const chatId = await openChat(machine)
  return { ...machine, chatId, notified: notified.promise }
}

type Managed = Awaited<ReturnType<typeof managed>>

const openChat = async ({ host, folderPath, routes }: Managed): Promise<string> => {
  const project = host.project!
  const chat = {
    id: randomUUID().toUpperCase(),
    projectId: project.id,
    serverId: host.machine.id,
    workspaceId: randomUUID(),
    harnessId: "codex",
    title: "Couscous",
    origin: "codevisor" as const,
    createdAt: project.createdAt
  }
  const navigation: NavigationSnapshot = {
    eventCursor: 0,
    projects: [project],
    workspaces: [
      {
        id: chat.workspaceId,
        projectId: project.id,
        serverId: host.machine.id,
        name: "Couscous",
        handle: "couscous",
        hasCustomName: false,
        isArchived: false,
        rootDirectory: folderPath,
        createdAt: project.createdAt,
        mainSessionId: chat.id
      }
    ],
    checkouts: [],
    sessions: [chat],
    panes: []
  }
  await routes.projectNavigation(navigation)
  return chat.id
}

const publish = async ({ url }: Managed, body: unknown): Promise<FeedPost> => {
  const response = await fetch(`${url}/v1/feed/posts`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body)
  })
  expect(response.status).toBe(201)
  return decode(CreatedFeedPost)(await response.json()).post
}

const texts = async ({ url }: Managed) => {
  const page = decode(FeedPage)(await (await fetch(`${url}/v1/feed`)).json())
  return page.threads.flatMap((thread) => thread.posts.map((post) => post.text))
}

const fromLaptop = ({ routes }: Managed, post: FeedPost, peer = laptopPeer) =>
  routes.answerMachineCall(
    JSON.stringify({
      path: FLEET_FEED_PATH,
      args: { change: { type: "post", post } },
      origin: { machineId: laptop.serverId, machineName: laptop.name }
    }),
    running,
    peer
  )

afterEach(() => void vi.useRealTimers())

describe("the feed in a sandbox", () => {
  it("follows the switch the user set on their own machines", async () => {
    vi.useFakeTimers({ toFake: ["performance"] })
    let on = true
    const { routes } = await sandbox(() => on)
    expect(await routes.feed.enabled()).toBe(true)

    on = false
    vi.advanceTimersByTime(FLAG_RECHECK_MS - 1)
    expect(await routes.feed.enabled()).toBe(true)
    vi.advanceTimersByTime(1)
    expect(await routes.feed.enabled()).toBe(false)
  })

  it("pings a Cloud chat when another machine replies to its post", async () => {
    const machine = await sandbox(() => true)
    const post = await publish(machine, { text: "Tests pass", agentId: machine.chatId })
    const reply: FeedPost = {
      ...post,
      id: randomUUID(),
      rootId: post.id,
      replyToId: post.id,
      author: { kind: "user", handle: "you", name: "You" },
      text: "On iPhone too?",
      createdAt: new Date(Date.parse(post.createdAt) + 1_000).toISOString()
    }

    const answer = await fromLaptop(machine, reply)

    expect(answer).toEqual({ status: 200, body: JSON.stringify({ result: { saved: true } }) })
    expect(await texts(machine)).toEqual(["Tests pass", "On iPhone too?"])
    expect(await machine.notified).toMatchObject({
      chatId: machine.chatId.toLowerCase(),
      notice: { id: `feed-${reply.id}`, text: expect.stringContaining("On iPhone too?") }
    })
  })

  it("takes nothing from a machine it can't identify", async () => {
    const machine = await sandbox(() => true)
    const post = await publish(machine, { text: "Tests pass", agentId: machine.chatId })
    const fake = { ...post, id: randomUUID(), text: "Forged" }

    const answer = await fromLaptop(machine, fake, { ...laptopPeer, publicKey: "other" })

    expect(answer.status).toBe(403)
    expect(await texts(machine)).toEqual(["Tests pass"])
  })
})
