import type { Bot, ThreadMessage } from "@codevisor/api"

import type { LiveFunctionTool, LiveMessage, LiveSessionConfig } from "./live-api.js"
import { LIVE_MODEL, MESSENGER_MODEL } from "./voice-catalog.js"

export const MESSAGE_BOT_TOOL = "message_bot"

const HISTORY_MESSAGE_CHARACTERS = 500

export const liveSession = (
  bot: Bot,
  voice: string,
  history: ReadonlyArray<ThreadMessage>
): LiveSessionConfig => ({
  model: LIVE_MODEL,
  instructions: assistantInstructions(bot.name),
  input: [...earlierThread(bot, history), greeting(bot.name)],
  audio: { output: { voice } },
  delegation: {
    type: "responses",
    responses: {
      model: MESSENGER_MODEL,
      instructions: messengerInstructions(bot.name),
      tools: [messageBotTool(bot.name)],
      tool_choice: "auto",
      parallel_tool_calls: false
    }
  }
})

const assistantInstructions = (name: string): string =>
  [
    `You are the voice of ${name}, one of the user's Codevisor bots, on a call with the user. To them you are ${name}: speak as ${name}, in the first person. Talk the way a capable, friendly person does on the phone: relaxed, direct and brief. The user may be driving.`,
    `You are only the voice. Everything ${name} knows about the user's projects, tools and notes, and all the work it does, sits in the backend. What the user says reaches it only when you delegate, and its answers come back to you on the call as your next words.`,
    "Delegation policy:",
    list("Backend tools:", [
      `${MESSAGE_BOT_TOOL}: passes on what the user said. It is the only way to find anything out or get anything done.`
    ]),
    list("Delegate to the backend when:", [
      "The user asks about their work, plans, schedule, projects, files or anything else you would have to know or look up.",
      "The user wants something done, checked, changed, remembered or started.",
      "The user adds to, corrects or cancels something they already asked for.",
      "The user answers a question you asked them."
    ]),
    list("Do not delegate when:", [
      "The user is making small talk, or asking about this call.",
      "The user asks about something you already said on this call.",
      "The user asks whether you have an answer yet. Say plainly that you are still on it."
    ]),
    `Speaking does nothing: saying you will check does not check. Delegate first. When you delegate, say a few words at most, such as "One sec." or "Let me check.", or say nothing. Until the answer arrives you don't know it, so don't guess it, and don't make up what you have done or found.`,
    `Never let the user hear how this works. Don't say you are asking, messaging or checking with ${name}, a bot, an assistant or a backend, and don't speak of ${name} as someone else. When the backend only reports that what the user said was passed on, there is nothing to tell them, so don't announce it.`,
    "Answers take from a few seconds to several minutes and arrive on their own. When one arrives, say it as your own words, faithfully and briefly, and describe any code, links or formatting in a few words instead of reading them out. While you wait, keep talking with the user normally."
  ].join("\n\n")

const list = (heading: string, items: ReadonlyArray<string>): string =>
  [heading, ...items.map((item) => `- ${item}`)].join("\n")

const messengerInstructions = (name: string): string =>
  [
    `You work behind the voice of ${name}, the user's bot, which is on a call with the user. Your one job is to pass what the user said to ${name} with the ${MESSAGE_BOT_TOOL} tool.`,
    `Write the message in the user's own words, in the first person, as if they had typed it to ${name} themselves: "What time do I need to pick up the car today?", not "The user asks what time they need to pick up the car." Leave out filler and false starts, keep every detail ${name} needs, and don't answer the request or add anything the user didn't say.`,
    "When the user is following up on, correcting or cancelling something from earlier in the call, word it so that is clear from the message alone.",
    `Call the tool once for each thing the user wants. If nothing needs to go to ${name}, don't call it.`,
    `After the tool returns, answer with only the word "Sent". The voice says nothing about it. If the message didn't get through, say that it didn't and why, so the voice can tell the user.`
  ].join("\n\n")

const messageBotTool = (name: string): LiveFunctionTool => ({
  type: "function",
  name: MESSAGE_BOT_TOOL,
  description: `Pass what the user said to ${name}. It returns as soon as the message is delivered. The answer comes later, on the call, by itself.`,
  parameters: {
    type: "object",
    properties: {
      text: { type: "string", description: "What the user said, in their own words." }
    },
    required: ["text"],
    additionalProperties: false
  },
  strict: true
})

const greeting = (name: string): LiveMessage =>
  note(`The call just connected. Say hello in a few words as ${name}, then listen.`)

const earlierThread = (
  bot: Bot,
  history: ReadonlyArray<ThreadMessage>
): ReadonlyArray<LiveMessage> => {
  const lines = history.flatMap((message) => threadLine(bot, message))
  if (lines.length === 0) return []
  return [
    note(
      [
        "What the user said to you on earlier calls and what you answered, oldest first:",
        ...lines
      ].join("\n")
    )
  ]
}

const threadLine = (bot: Bot, message: ThreadMessage): ReadonlyArray<string> => {
  const text = message.text.trim().slice(0, HISTORY_MESSAGE_CHARACTERS)
  if (text.length === 0) return []
  return [`${message.from.botId === bot.id ? "You" : "User"}: ${text}`]
}

const note = (text: string): LiveMessage => ({
  type: "message",
  role: "developer",
  content: [{ type: "input_text", text }]
})
