import { Effect } from "effect"

import type { ChatWrites } from "./chat-writes.js"

const recentItems = 8

export const echoesHiddenPrompt = (writes: ChatWrites, title: string) =>
  Effect.map(writes.recentTranscript(recentItems), (items) => {
    const prompt = items.findLast((item) => item.role === "user")
    if (prompt?.origin !== "event") return false
    return sameText(prompt.text, title)
  })

const sameText = (prompt: string, title: string): boolean =>
  normalized(prompt).startsWith(normalized(title).replace(/(…|\.\.\.)$/, ""))

const normalized = (text: string): string => text.replace(/\s+/g, " ").trim()
