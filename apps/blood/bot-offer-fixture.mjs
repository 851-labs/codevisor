import assert from "node:assert/strict"
import { mkdtemp, realpath, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { botSetup } from "./bot-home-fixture.mjs"
import { registerSession } from "./bot-session-fixture.mjs"
import { botDirectory } from "./bots.mjs"
import { Delivery } from "./delivery.mjs"
import { stagedFiles } from "./prompt-fixture.mjs"
import { UnsentPrompt } from "./worktree-http.mjs"

const route = "bot:fern"
const info = { id: "local", kind: "local", machineId: "machine" }

export async function botOfferFixture(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "blood-offers-")))
  t.after(() => rm(root, { recursive: true, force: true }))
  const setup = botSetup()
  const { session, conversation, context } = setup
  const pages = new Map([
    ["/v1/navigation", { projects: [], workspaces: [], sessions: [], panes: [], checkouts: [] }]
  ])
  setup.register(pages)
  const { navigation, page, path } = await registerSession(setup, pages, root)
  const prefix = "/v1/sessions/" + session.id
  const queue = pages.get(prefix + "/queue")
  pages.set(prefix + "/transcript?limit=32", context)
  pages.set(prefix + "/conversation?limit=32", conversation)
  const reads = []
  const posts = []
  const files = stagedFiles()
  const transport = {
    receipt: (body) => ({
      accepted: true,
      sessionId: session.id,
      queueItemId: body.messageId,
      delivered: "queued"
    })
  }
  const delivery = new Delivery({
    files,
    async post(id, body, validate) {
      assert.equal(id, session.id)
      transport.beforePost?.()
      try {
        validate?.(page, { navigation, queue })
      } catch (error) {
        throw new UnsentPrompt("Changed", { cause: error })
      }
      posts.push(body)
      return transport.receipt(body)
    }
  })
  async function get(key) {
    reads.push(key)
    await transport.beforeRead?.(key)
    const source = pages.get("/v1/" + key)
    if (!source) throw new Error("Unexpected read " + key)
    return structuredClone(source)
  }
  function echo({ ticket, text }, fields = {}) {
    const { messages } = conversation
    messages.push({
      ...messages[0],
      sequence: messages.length + 1,
      id: ticket,
      sender: "user",
      text,
      ...fields
    })
  }
  const directory = botDirectory(info, get, delivery)
  await directory.load()
  const fresh = () => directory.open(route)
  const home = await fresh()
  return {
    home,
    fresh,
    delivery,
    session,
    page,
    path,
    queue,
    echo,
    transport,
    directory,
    files,
    reads,
    posts,
    conversation,
    pages,
    prefix,
    submit: delivery.submit.bind(delivery),
    dismiss: (ticket) => delivery.dismissBot(route, ticket, home.bot_scope)
  }
}
