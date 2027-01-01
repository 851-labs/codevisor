import { ago, demoId } from "./world.mjs"

const startedAgo = 20 * 60
const workingSeconds = 95
const itemsPerChat = 100

const tonesAnswer = `Every hand and face now has its five tones. Press and hold an emoji to choose one, and the picker uses it from then on.

- \`tones.ts\` has the modifiers, and knows which emoji take one.
- The choice is kept in \`settings.json\`, for each person.

\`\`\`ts
export function withTone(emoji: string, tone: Tone): string {
  if (tone === "none" || !takesTone(emoji)) return emoji
  return emoji + MODIFIERS[tone]
}
\`\`\`

Couples with two tones aren’t in yet, because they need a second choice.`

const searchAnswer = `Yes. Search looks at the emoji without its tone, so **wave** finds 👋 and all of its variants as one result.

| Search | Finds |
| --- | --- |
| wave | 👋 in your tone |
| dark wave | 👋🏿 |`

const question = {
  sessionUpdate: "question",
  questionId: "flag-search",
  message: "Flags are two letters each.",
  questions: [
    {
      id: "match",
      header: "Search",
      question: "How should search find a flag?",
      allowsOther: true,
      options: [
        { label: "By country name", description: "Typing “norway” finds the flag" },
        { label: "By country code", description: "Typing “no” finds the flag" },
        { label: "Both", description: "Names first, then codes" }
      ]
    }
  ]
}

const text = (words) => ({ text: words })
const command = (title, line, output, fields = {}) => ({
  title,
  kind: "execute",
  rawInput: { command: line },
  content: [{ type: "content", content: { type: "text", text: output } }],
  ...fields
})

const conversations = {
  "Add skin tones to the picker": [
    {
      prompt: "Let people pick a skin tone for hands and faces, and remember it.",
      seconds: 72,
      parts: [
        text("I’ll look at how the picker finds an emoji first."),
        command("Find the picker", "rg withTone src", "src/tones.ts"),
        text(tonesAnswer)
      ]
    },
    { prompt: "Does search find the variants too?", seconds: 9, parts: [text(searchAnswer)] }
  ],
  "Cache prompt prefixes between runs": [
    {
      isGenerating: true,
      parts: [
        text("I’ll check how the cache handles repeated prompts."),
        command("Found the cache", "rg prefix src", "src/cache.ts"),
        {
          title: "Read search.ts",
          kind: "read",
          rawInput: { path: "src/search.ts" },
          content: [{ type: "content", content: { type: "text", text: "export const limit = 20" } }]
        },
        command(
          "Ran cache tests",
          "bun test cache",
          "Expected a cache hit on the second request.",
          {
            status: "failed"
          }
        ),
        {
          title: "Edited cache.ts",
          kind: "edit",
          content: [
            {
              type: "diff",
              path: "src/cache.ts",
              oldText: "const key = prompt\n",
              newText: "const key = prefix + prompt\n"
            }
          ]
        },
        text("I fixed the cache key. I’ll run the tests again."),
        command("Running tests", "bun test", "", { status: "in_progress" })
      ]
    }
  ],
  "Show fan speed in the menu bar": [
    {
      isGenerating: true,
      attachments: [
        {
          fileId: "icon",
          name: "Icon.png",
          mimeType: "image/png",
          kind: "image",
          sizeBytes: 28523
        },
        {
          fileId: "film",
          name: "Northern.mp4",
          mimeType: "video/mp4",
          kind: "file",
          sizeBytes: 311688
        }
      ],
      parts: [
        text("I’ll read the code around it first."),
        { kind: "image_generation", title: "Generating image", status: "in_progress" }
      ]
    }
  ],
  "Chart token spend per model": [
    {
      seconds: 12,
      parts: [
        text(
          "See the [guide](https://example.org/guide), [README](README.md) or [report](https://example.invalid)."
        )
      ]
    }
  ],
  "Fix search for flag emoji": [
    {
      isGenerating: true,
      pendingQuestion: question,
      parts: [
        text("Flags are two letters each. I can match the letters, or the names of the countries.")
      ]
    }
  ],
  "Add an RSS feed to the blog": [
    { stopReason: "error", stopDetail: "The build broke.", retryable: true, seconds: 38, parts: [] }
  ]
}

const plainTurn = {
  seconds: 38,
  parts: [text("Done. The tests pass, and the change is in one commit.")]
}

const turnsOf = (chat) =>
  (conversations[chat.title] ?? [plainTurn]).map((turn) => ({ prompt: `${chat.title}.`, ...turn }))

const itemId = (chat, sequence) => demoId(Number(chat.id.slice(-12)) * itemsPerChat + sequence)

const promptItem = (chat, turn, index) => ({
  id: itemId(chat, index * 2 + 1),
  sessionId: chat.id,
  sequence: index * 2 + 1,
  role: "user",
  text: turn.prompt,
  createdAt: ago(startedAgo),
  updatedAt: ago(startedAgo),
  isGenerating: false,
  hasDetails: false,
  attachments: turn.attachments ?? [],
  revision: 1
})

const ending = (turn) => {
  if (turn.isGenerating) return {}
  return {
    endedAt: ago(startedAgo - turn.seconds),
    stopReason: turn.stopReason ?? "end_turn",
    ...(turn.stopDetail && { stopDetail: turn.stopDetail }),
    ...(turn.retryable && { retryable: true })
  }
}

const isText = (part) => part.text !== undefined

const shownText = (turn) => {
  const comesWithDetails = turn.isGenerating && turn.parts.length > 1
  if (comesWithDetails) return ""
  return turn.parts.findLast(isText)?.text ?? ""
}

const replyItem = (chat, turn, index) => ({
  id: itemId(chat, index * 2 + 2),
  sessionId: chat.id,
  sequence: index * 2 + 2,
  role: "assistant",
  text: shownText(turn),
  createdAt: ago(startedAgo),
  updatedAt: ago(startedAgo - (turn.seconds ?? 0)),
  isGenerating: turn.isGenerating ?? false,
  hasDetails: turn.parts.length > 1,
  turnId: `turn-${chat.id}-${index}`,
  startedAt: turn.isGenerating ? ago(workingSeconds) : ago(startedAgo),
  ...ending(turn),
  revision: 1
})

export const transcriptOf = (chat, eventCursor) => {
  const turns = turnsOf(chat)
  const { pendingQuestion } = turns.at(-1)
  return {
    items: turns.flatMap((turn, index) => [
      promptItem(chat, turn, index),
      replyItem(chat, turn, index)
    ]),
    hasMore: false,
    hasNewer: false,
    eventCursor,
    stateUpdates: [],
    setupActivities: [],
    ...(pendingQuestion && { pendingQuestion })
  }
}

const detailPayload = (part, index) => {
  const state = { isSnapshot: true, statePosition: index, stateRevision: index + 1 }
  if (isText(part)) {
    const content = { type: "text", text: part.text }
    return {
      sessionUpdate: "agent_message_chunk",
      messageId: `message-${index}`,
      content,
      ...state
    }
  }
  return {
    sessionUpdate: "tool_call",
    toolCallId: `tool-${index}`,
    status: "completed",
    ...state,
    ...part
  }
}

export const detailsOf = (chat, id, eventCursor) => {
  const turn = turnsOf(chat).find((_, index) => itemId(chat, index * 2 + 2) === id.toLowerCase())
  return {
    itemId: id,
    revision: 1,
    eventCursor,
    entries: (turn?.parts ?? []).map((part, index) => ({
      key: isText(part) ? `message:message-${index}` : `tool:tool-${index}`,
      position: index,
      revision: index + 1,
      payload: detailPayload(part, index)
    }))
  }
}
