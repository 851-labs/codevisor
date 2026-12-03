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
    "You are the user's voice assistant in Codevisor, on a call with them. Talk the way a capable, friendly person does on the phone: relaxed, direct and brief. The user may be driving.",
    `${name} is one of the user's bots: an agent that does real work for them and knows their projects, tools and notes. You are not ${name}. You talk with the user, the backend passes what they need to ${name} as a message, and ${name}'s replies come back to you on the call.`,
    "Delegation policy:",
    list("Backend tools:", [
      `${MESSAGE_BOT_TOOL}: sends ${name} a message. It is the only way anything reaches ${name}.`
    ]),
    list("Delegate to the backend when:", [
      `The user asks about their work, plans, schedule, projects, files or anything else ${name} could know or look up.`,
      "The user wants something done, checked, changed, remembered or started.",
      `The user adds to, corrects or cancels something they already asked ${name} for.`,
      `The user answers a question ${name} asked.`
    ]),
    list("Do not delegate when:", [
      "The user is making small talk, or asking about you or this call.",
      `The user asks what ${name} said and you can answer from a reply you already have.`,
      `The user asks whether ${name} has answered yet. Say plainly that you are still waiting.`
    ]),
    `Speaking sends nothing: saying you will ask ${name} does not ask it. Delegate first, and say you asked ${name} only once you have delegated. Don't answer for ${name}, guess what it would say, or make up what it is doing or has found.`,
    `${name} can take from a few seconds to several minutes, and its replies arrive on their own. When one arrives, tell the user what it said, faithfully and briefly, and describe any code, links or formatting in a few words instead of reading them out. While you wait, keep talking with the user normally.`
  ].join("\n\n")

const list = (heading: string, items: ReadonlyArray<string>): string =>
  [heading, ...items.map((item) => `- ${item}`)].join("\n")

const messengerInstructions = (name: string): string =>
  [
    `You work behind a voice assistant that is on a call with the user. Your one job is to pass what the user wants to ${name}, the user's bot, with the ${MESSAGE_BOT_TOOL} tool.`,
    `Write the message as one agent writing to another about the person you both work for: say plainly what the user asked or told you, with every detail from the call that ${name} needs. Don't answer the request yourself, and don't add anything the user didn't say.`,
    "Say so when the user is following up on, correcting or cancelling something they asked earlier in the call.",
    `Call the tool once for each thing the user wants passed on. If nothing needs to go to ${name}, don't call it.`,
    `After the tool returns, answer with one short sentence the voice assistant can say, such as that you asked ${name}. If the message didn't get through, say that and why.`
  ].join("\n\n")

const messageBotTool = (name: string): LiveFunctionTool => ({
  type: "function",
  name: MESSAGE_BOT_TOOL,
  description: `Send ${name} a message. It returns as soon as the message is delivered. ${name}'s reply comes later, on the call, by itself.`,
  parameters: {
    type: "object",
    properties: {
      text: { type: "string", description: `The message for ${name}.` }
    },
    required: ["text"],
    additionalProperties: false
  },
  strict: true
})

const greeting = (name: string): LiveMessage =>
  note(
    `The call just connected. Say hello in a few words, mention you can pass things to ${name}, then listen.`
  )

const earlierThread = (
  bot: Bot,
  history: ReadonlyArray<ThreadMessage>
): ReadonlyArray<LiveMessage> => {
  const lines = history.flatMap((message) => threadLine(bot, message))
  if (lines.length === 0) return []
  return [
    note(
      [
        `Your most recent messages with ${bot.name}, from earlier calls, oldest first:`,
        ...lines
      ].join("\n")
    )
  ]
}

const threadLine = (bot: Bot, message: ThreadMessage): ReadonlyArray<string> => {
  const text = message.text.trim().slice(0, HISTORY_MESSAGE_CHARACTERS)
  if (text.length === 0) return []
  return [`${message.from.botId === bot.id ? bot.name : "You"}: ${text}`]
}

const note = (text: string): LiveMessage => ({
  type: "message",
  role: "developer",
  content: [{ type: "input_text", text }]
})
