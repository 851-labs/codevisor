import { replying } from "./claude-scripts.mjs"
import { gateway, scenariosFor } from "./scenarios.mjs"

const { same, say, open, conversation, play } = scenariosFor("claude-code", { turns: replying })

const account = { id: "work", profileKind: "managed", env: { MINE: "yes" }, unsetEnv: ["HIDDEN"] }

same("starts a chat with an account and a tool gateway", {}, async (side) => {
  const opened = await side.ask(
    side.agents.createAgentSession("claude-code", side.folder, side.sink, account, gateway)
  )
  side.session = opened.value
  return [opened, await say(side, "hello"), side.agents.loadedAgentSessions()]
})

const load = (side, options) => {
  side.session = "11111111-1111-4111-8111-111111111111"
  return side.ask(
    side.agents.loadAgentSession(
      "claude-code",
      side.session,
      side.folder,
      side.sink,
      undefined,
      undefined,
      options
    )
  )
}

same("loads a chat and describes it", {}, async (side) => [
  await load(side),
  await load(side),
  await say(side, "hello")
])

same("copies a chat", {}, async (side) => [
  await open(side, { forkFrom: "earlier" }),
  await say(side, "hello")
])

conversation("answers a message", {}, async (side) => [await say(side, "hello")])

void play("Claude chats")
