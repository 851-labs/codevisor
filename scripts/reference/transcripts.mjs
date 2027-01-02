import { boardTurn } from "./apps.mjs"
import { longTurns, pageOf } from "./long-chat.mjs"
import { worktreeActivity } from "./setup.mjs"
import { ago, demoId, workingSeconds } from "./world.mjs"

const startedAgo = 20 * 60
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

const planDocument = [
  "Count requests for each client over a rolling minute.",
  "Return a retry time when a client reaches its limit.",
  "Test the boundary with a simulated clock.",
  "Check that clients on the same network have separate limits."
]
  .map((line, i) => `${i + 1}. ${line}`)
  .join("\n")

const conversations = {
  "Add rate limiting to the API": [
    {
      seconds: 16,
      pendingPlanApproval: true,
      planDocument,
      parts: [text("I’ve drafted a plan for the API limits.")]
    }
  ],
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

const examples = {
  "Fix search for flag emoji": {
    isGenerating: true,
    parts: [text("I’ll run the flag search tests.")],
    pendingQuestion: {
      sessionUpdate: "question",
      questionId: "flag-tests",
      message: "bun test flags",
      questions: [
        {
          header: "Permission",
          id: "approval",
          isApproval: true,
          allowsOther: false,
          question: "Allow Bash?",
          options: [{ label: "Allow" }, { label: "Deny" }]
        }
      ]
    }
  },
  "Rotate the TLS certificates": {
    isGenerating: true,
    parts: [text("I’ll check which certificates expire first.")],
    goal: {
      objective: "Rotate the TLS certificates",
      status: "active",
      tokensUsed: 1400,
      tokenBudget: 8000,
      timeUsedSeconds: 95,
      createdAt: ago(95),
      updatedAt: ago(2)
    }
  },
  "Redesign the pricing page": {
    isGenerating: true,
    parts: [text("I’ll start with the plan cards and check the layout on narrow screens.")],
    sessionPlan: {
      entries: ["Check the existing prices", "Lay out the plan cards", "Test on a phone"].map(
        (content, index) => ({
          content,
          status: ["completed", "in_progress", "pending"][index],
          priority: "medium"
        })
      )
    }
  },
  "Show fan speed in the menu bar": {
    isGenerating: true,
    parts: [
      text("I’ll read the code around it first."),
      {
        thought: "The menu bar item needs a short label. I’ll check how often the sensor refreshes."
      }
    ]
  },
  "Chart token spend per model": {
    isGenerating: true,
    parts: [
      text("I’ll find where usage is recorded."),
      {
        title: "Search for token counts",
        kind: "search",
        rawInput: { query: "tokens", path: "src" },
        content: [
          {
            type: "content",
            content: { type: "text", text: "src/usage.ts:12: const tokens = input + output" }
          }
        ]
      },
      {
        title: "Read the chart guide",
        kind: "fetch",
        rawInput: { url: "https://example.org/guide" },
        content: [
          { type: "content", content: { type: "text", text: "Group usage by model and day." } }
        ]
      },
      text("I found both input and output counts. I’ll group them by model."),
      {
        title: "Check usage totals",
        kind: "agent",
        status: "in_progress",
        rawInput: {
          description: "Check usage totals",
          prompt: "Verify the totals against the daily report.",
          subagent_type: "Explore"
        }
      }
    ]
  }
}

export const hasExample = (chat) => Object.hasOwn(examples, chat.title)

const turnsOf = (chat) => {
  if (chat.messages) return longTurns(chat.messages)
  const turns =
    chat.example && examples[chat.title]
      ? [examples[chat.title]]
      : (conversations[chat.title] ?? [plainTurn])
  return [...turns, ...(chat.app ? [boardTurn] : [])].map((turn) => ({
    prompt: `${chat.title}.`,
    ...turn
  }))
}

const firstLongItem = 500_000_000
const itemId = (chat, sequence) =>
  demoId(
    chat.messages ? firstLongItem + sequence : Number(chat.id.slice(-12)) * itemsPerChat + sequence
  )

export const growingItem = (chat) => itemId(chat, turnsOf(chat).length * 2)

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
  ...(turn.planDocument && {
    planDocument: turn.planDocument,
    planProposedAt: ago(startedAgo - turn.seconds)
  }),
  ...ending(turn),
  ...(turn.apps && { apps: turn.apps }),
  revision: 1
})

const itemsOf = (chat, turns) =>
  turns.flatMap((turn, index) => [promptItem(chat, turn, index), replyItem(chat, turn, index)])

const longItems = new Map()
const longItemsOf = (chat, turns) => {
  if (!longItems.has(chat.messages)) longItems.set(chat.messages, itemsOf(chat, turns))
  return longItems.get(chat.messages)
}

const pageFor = (chat, turns, query) => {
  if (chat.messages) return pageOf(longItemsOf(chat, turns), query)
  if (chat.worktree) return { items: [promptItem(chat, turns[0], 0)] }
  return { items: itemsOf(chat, turns) }
}

export const transcriptOf = (chat, eventCursor, query) => {
  const turns = chat.recovery === "empty" ? [] : turnsOf(chat)
  const { pendingQuestion, pendingPlanApproval, goal, sessionPlan } = turns.at(-1) ?? {}
  return {
    ...(chat.backgroundTasks && { backgroundTasks: chat.backgroundTasks }),
    hasMore: chat.recovery === "older",
    ...(chat.recovery === "older" && { nextBefore: "previous" }),
    hasNewer: false,
    ...pageFor(chat, turns, query),
    eventCursor,
    stateUpdates: [],
    setupActivities: chat.worktree ? [worktreeActivity(chat.worktree)] : [],
    ...(pendingPlanApproval && { pendingPlanApproval }),
    ...(sessionPlan && { sessionPlan }),
    ...(goal && { goal }),
    ...(pendingQuestion && { pendingQuestion })
  }
}

const detailPayload = (part, index) => {
  const state = { isSnapshot: true, statePosition: index, stateRevision: index + 1 }
  if (part.thought)
    return {
      sessionUpdate: "agent_thought_chunk",
      messageId: "thought-" + index,
      content: { type: "text", text: part.thought },
      ...state
    }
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
