import {
  AddBotProjectRequest,
  CreateBotRequest,
  ForkBotRequest,
  PreviewBotMascotRequest,
  UpdateBotRequest
} from "@codevisor/api"
import {
  botMascotColors,
  botMascotEyewear,
  botMascotHats,
  botMascotSwatches,
  type ItemOption
} from "@codevisor/bot-mascot"
import { Schema } from "effect"

import { apiTool, integerQuery, type CodevisorApiToolSpec } from "./codevisor-api-tool-spec.js"

export const BOT_TOOL_DEFAULTS = { symbolName: "sparkles" } as const

const MessageBotBody = Schema.Struct({ text: Schema.String })

const colorable = (items: ReadonlyArray<ItemOption<string>>): string =>
  items
    .filter((item) => item.swatches.length > 0)
    .map((item) => `${item.id} (${item.swatches.join(", ")})`)
    .join("; ")

const ItemColor = (part: string, items: ReadonlyArray<ItemOption<string>>) =>
  Schema.optional(
    Schema.Literals(["auto", ...botMascotSwatches.map((swatch) => swatch.id)])
  ).annotate({
    description: `The ${part}'s color. auto (the default) picks one to suit the body color. Only these take a color, from their own list: ${colorable(items)}.`
  })

const BotMascot = Schema.Struct({
  color: Schema.optional(Schema.Literals(botMascotColors.map((color) => color.id))),
  hat: Schema.optional(Schema.Literals(["none", ...botMascotHats.map((hat) => hat.id)])),
  hatColor: ItemColor("hat", botMascotHats),
  eyewear: Schema.optional(
    Schema.Literals(["none", ...botMascotEyewear.map((eyewear) => eyewear.id)])
  ),
  eyewearColor: ItemColor("eyewear", botMascotEyewear)
}).annotate({
  description:
    "Pass only the mascot fields to change. Use none to remove a hat or eyewear. Changing an accessory resets its color to auto unless you supply a color. See bots.mascot_options and bots.mascot_preview."
})

const PreviewMascotBody = Schema.Struct({
  ...PreviewBotMascotRequest.fields,
  mascot: Schema.optional(BotMascot)
})

export const validateBotMascot = (value: unknown): void => {
  const mascot = Schema.decodeUnknownSync(BotMascot)(value, { onExcessProperty: "error" })
  checkSwatch(botMascotHats, mascot.hat, mascot.hatColor)
  checkSwatch(botMascotEyewear, mascot.eyewear, mascot.eyewearColor)
}

const checkSwatch = (
  items: ReadonlyArray<ItemOption<string>>,
  id: string | undefined,
  color: string | undefined
): void => {
  if (id === undefined || color === undefined || color === "auto") return

  const item = items.find((choice) => choice.id === id)
  if (item?.swatches.some((swatch) => swatch === color)) return
  throw new Error(`${id} does not offer ${color}. See bots.mascot_options() for available colors.`)
}

const ConfigSelections = Schema.Record(Schema.String, Schema.String).annotate({
  description:
    'Options for the bot\'s chat keyed by option id, such as { model: "…" } or { effort: "high" }. server.capabilities({ harnessId }) lists the harness\'s configOptions with their ids and values.'
})

const CreateBotBody = Schema.Struct({
  name: CreateBotRequest.fields.name,
  harnessId: CreateBotRequest.fields.harnessId.annotate({
    description: "The bot's harness, an id from harnesses.list(). It can't change later."
  }),
  projectIds: CreateBotRequest.fields.projectIds.annotate({
    description: "Projects from projects.list() to check out into the bot's folder. Can be empty."
  }),
  configSelections: Schema.optional(ConfigSelections),
  mascot: Schema.optional(BotMascot)
})

const ForkBotBody = Schema.Struct({
  harnessId: ForkBotRequest.fields.harnessId.annotate({
    description:
      "The fork's harness, an id from harnesses.list(). It can differ from the bot's own; that's the point of a fork."
  }),
  name: Schema.optional(
    Schema.String.annotate({
      description: "The fork's name. Defaults to the bot's name plus (fork)."
    })
  ),
  configSelections: Schema.optional(ConfigSelections),
  mascot: Schema.optional(
    BotMascot.annotate({ description: "The fork's avatar. Defaults to the bot's own mascot." })
  ),
  moveAgents: Schema.optional(
    Schema.Boolean.annotate({
      description:
        "true (the default) transfers every agent the bot started to the fork, so their results go to it. false leaves them with the bot."
    })
  ),
  toMachine: Schema.optional(
    Schema.String.annotate({
      description:
        "Another machine (id or name, from machines.list()) to put the fork on. It clones the bot's projects there if needed and copies its notes, conversation and files. Defaults to the bot's own machine. Pass machine as usual for the bot's own machine."
    })
  )
})

const UpdateBotBody = Schema.Struct({
  name: UpdateBotRequest.fields.name,
  configSelections: Schema.optional(ConfigSelections),
  mascot: Schema.optional(BotMascot),
  about: Schema.optional(
    Schema.String.annotate({
      description:
        "What the bot does, in a sentence or two. The bot keeps this current itself; set it only to correct it."
    })
  ),
  isArchived: Schema.optional(
    Schema.Boolean.annotate({
      description: "true archives the bot: it stops and moves to Archived. false restores it."
    })
  )
})

export const codevisorBotApiTools: ReadonlyArray<CodevisorApiToolSpec> = [
  apiTool(
    "bots.list",
    "List this machine's Codevisor bots, archived ones included: botId, name, about (what the bot does, in its own words; absent until it has said), mascot, harnessId, configSelections (the options picked for its chat, such as its model; absent while it uses the harness defaults), isArchived, projects (each checked-out repository), rootPath (the bot's folder) and agentId (the bot's own chat, for agents.status).",
    "GET",
    "/v1/bots"
  ),
  apiTool("bots.get", "Read one bot, with the same fields as bots.list.", "GET", "/v1/bots/:id"),
  apiTool(
    "bots.mascot_options",
    "List mascot colors, hats and eyewear with their IDs and available swatches, plus nextBotMascot, the default for a new bot.",
    "GET",
    "/v1/bot-mascots"
  ),
  apiTool(
    "bots.mascot_preview",
    "Show a PNG of a bot's mascot by botId, or omit botId to see the next new bot's mascot. Optionally try mascot changes without saving. Framing defaults to portrait. Use figure for the full body.",
    "POST",
    "/v1/bot-mascots/preview",
    { body: PreviewMascotBody, response: "image" }
  ),
  apiTool(
    "bots.create",
    "Create a bot on this machine, the same as New Bot in the app: it shows up in the user's sidebar on every device. Codevisor checks each project out into the bot's own folder and starts its chat. A new mascot defaults to the next body color and no accessories. Returns the bot.",
    "POST",
    "/v1/bots",
    { body: CreateBotBody }
  ),
  apiTool(
    "bots.update",
    "Change a bot's name, mascot or chat options such as its model, or archive (isArchived: true) and restore it. Pass only what changes. Returns the bot.",
    "PATCH",
    "/v1/bots/:id",
    { body: UpdateBotBody }
  ),
  apiTool(
    "bots.fork",
    "Fork a bot onto another harness, model or machine, the same as Fork… in the app. The fork gets fresh project checkouts, independent copies of files outside those checkouts, the bot's mascot, notes and conversation, and a summary on its first turn. On the same machine, event subscriptions and reminders are copied so both bots receive future events. Returns the new bot.",
    "POST",
    "/v1/bots/:id/fork",
    { body: ForkBotBody }
  ),
  apiTool(
    "bots.projects_add",
    "Add a project to a bot and check its repository out into the bot's folder. Get projectIds from projects.list(). Returns the bot.",
    "POST",
    "/v1/bots/:id/projects",
    { body: AddBotProjectRequest }
  ),
  apiTool(
    "bots.projects_remove",
    "Remove a project from a bot and delete its checkout. Returns the bot.",
    "DELETE",
    "/v1/bots/:id/projects/:projectId"
  ),
  apiTool(
    "bots.message",
    'Send a message to a bot, from you: another bot, or an agent. Write as yourself to a peer, saying what the user needs and whose it is ("Can you log Maya\'s lunch?"), not as if you were the user. For a bot on another machine pass machine. It lands in your thread with that bot, which the user is not part of, and the bot reads it at its next step. Its reply reaches you as a <codevisor-event type="thread.message">. A bot refuses this from an agent it started, whose final reply it already gets. Returns { sent, threadId, messageId }.',
    "POST",
    "/v1/bots/:id/messages",
    { body: MessageBotBody }
  ),
  apiTool(
    "bots.messages",
    "Read your thread with a bot, oldest first: { threadId?, items: [{ from, mine, text, sentAt }], next? }. Pass next back as before for older ones.",
    "GET",
    "/v1/bots/:id/messages",
    {
      query: [
        integerQuery(
          "limit",
          "How many messages to return, newest last. Defaults to 10, at most 50."
        ),
        integerQuery(
          "before",
          "The next value from the previous call, to page back to older messages."
        )
      ]
    }
  ),
  apiTool(
    "bots.delete",
    "Delete a bot for good: its chat, its agents' workspaces and its folder. Use bots.update({ isArchived: true }) to keep it restorable. Confirm with the user first.",
    "DELETE",
    "/v1/bots/:id",
    { confirm: true }
  )
]
