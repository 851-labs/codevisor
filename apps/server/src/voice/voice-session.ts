import type { Bot, BotMessage } from "@codevisor/api"

import type { LiveMessage, LiveSessionConfig } from "./live-api.js"
import { LIVE_MODEL } from "./voice-catalog.js"

export const HISTORY_MESSAGES = 20

const HISTORY_MESSAGE_CHARACTERS = 600

export const liveSession = (
  bot: Bot,
  voice: string,
  history: ReadonlyArray<BotMessage>
): LiveSessionConfig => ({
  model: LIVE_MODEL,
  instructions: instructionsFor(bot.name),
  input: [...history.flatMap(spokenHistory), greeting(bot.name)],
  audio: { output: { voice } },
  delegation: { type: "client" }
})

const instructionsFor = (name: string): string =>
  [
    `You are the voice of ${name}, a Codevisor bot the user is talking to on a call. ${name} does the thinking and the work. You carry the conversation.`,
    `Hand everything the user asks, tells you or wants done to ${name}. Never answer for it, guess what it would say, or make up the state of its work.`,
    `You handle only the conversation itself: saying hello, acknowledging, asking the user to repeat something you didn't catch, and repeating what ${name} already said.`,
    `When ${name} replies, say what it said faithfully and briefly, speaking as ${name}. Don't add to it. Leave out code, links and formatting; describe them in a few words instead.`,
    `${name} can take from a few seconds to several minutes. Say it is working on it, and don't fill the wait with guesses.`,
    "Keep everything short. The user may be driving."
  ].join("\n\n")

const greeting = (name: string): LiveMessage => ({
  type: "message",
  role: "developer",
  content: [
    {
      type: "input_text",
      text: `The call just connected. Say a few words of hello as ${name}, then listen.`
    }
  ]
})

const spokenHistory = (message: BotMessage): ReadonlyArray<LiveMessage> => {
  const text = message.text.trim().slice(0, HISTORY_MESSAGE_CHARACTERS)
  if (text.length === 0) return []
  if (message.sender === "user") return [said("user", "input_text", text)]
  if (message.sender === "bot") return [said("assistant", "output_text", text)]
  return []
}

const said = (
  role: LiveMessage["role"],
  type: LiveMessage["content"][number]["type"],
  text: string
): LiveMessage => ({ type: "message", role, content: [{ type, text }] })
