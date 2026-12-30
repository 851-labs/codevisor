import assert from "node:assert/strict"
import { test } from "node:test"

import { botSetup } from "./bot-home-fixture.mjs"
import { botDirectory } from "./bots.mjs"
import { drawing, renderMascot } from "./mascots.mjs"

async function setup() {
  const sample = botSetup()
  const { bot, conversation, context } = sample
  const pages = new Map([["/v1/navigation", { projects: [], workspaces: [], sessions: [] }]])
  bot.mascot = { color: "sky", hat: "beret", eyewear: "monocle" }
  sample.register(pages)
  const directory = botDirectory(
    { kind: "local", id: "local", machineId: "demo" },
    async (path) => {
      if (path.endsWith("/transcript?limit=32")) return structuredClone(context)
      return structuredClone(pages.get("/v1/" + path.split("?")[0]))
    }
  )
  await directory.load()
  return { bot, conversation, context, read: () => directory.conversation(bot.id) }
}

test("a working bot shows its own clipboard pose only until it finishes", async () => {
  const { bot, conversation, read } = await setup()
  assert.equal((await read()).working_figure, undefined)
  conversation.working = true
  const busy = await read()
  assert.equal(busy.following, true)
  const library = await import("../../packages/bot-mascot/dist/index.js")
  const config = drawing(bot.mascot, library)
  assert.equal(
    busy.working_figure,
    await renderMascot(library, { ...config, mood: "working" }, 52, false)
  )
  assert.equal(Buffer.from(busy.working_figure, "base64").length, 52 * 52 * 4)
  assert.notEqual(busy.working_figure, await renderMascot(library, config, 52, false))
  bot.mascot.color = "sunny"
  const changed = await read()
  assert.notEqual(changed.working_figure, busy.working_figure)
  assert.notEqual(changed.portrait, busy.portrait)
  conversation.working = false
  assert.equal((await read()).working_figure, undefined)
  delete bot.mascot
  conversation.working = true
  const plain = await read()
  assert.equal(plain.working_figure, undefined)
  assert.equal(plain.portrait, undefined)
  assert.equal(plain.following, true)
})

test("typing uses only a current public final phase and never projects bot transcript text", async () => {
  const { conversation, context, read } = await setup()
  const tail = {
    sessionId: "fern-session",
    id: "assistant",
    role: "assistant",
    sequence: 3,
    phase: "final",
    isGenerating: true,
    text: "Do not forward"
  }
  context.items = [tail]
  context.hasNewer = false
  assert.equal((await read()).bot_typing, undefined)
  conversation.working = true
  const typing = await read()
  assert.equal(typing.bot_typing, true)
  assert.ok(!JSON.stringify(typing).includes(tail.text))
  for (const change of [
    { phase: "commentary" },
    { isGenerating: false },
    { sessionId: "other" },
    { metadata: { private: true } },
    { role: "user" },
    { parentToolCallId: "parent" },
    { id: "" }
  ]) {
    context.items = [{ ...tail, ...change }]
    assert.equal((await read()).bot_typing, undefined)
  }
  context.items = [tail, { ...tail, id: "other", sequence: 2 }]
  assert.equal((await read()).bot_typing, undefined)
  context.items = [tail]
  context.hasNewer = true
  assert.equal((await read()).bot_typing, undefined)
})
