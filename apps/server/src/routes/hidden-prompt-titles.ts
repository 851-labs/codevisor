import type { EventWrites } from "../event-writes.js"

const recentItems = 8

export const echoesHiddenPrompt = (
  writes: EventWrites,
  sessionId: string,
  title: string
): boolean => {
  const { items } = writes.read(writes.db.getTranscriptPage(sessionId, undefined, recentItems))
  const prompt = items.findLast((item) => item.role === "user")
  if (prompt?.origin !== "event") return false

  return sameText(prompt.text, title)
}

const sameText = (prompt: string, title: string): boolean =>
  normalized(prompt).startsWith(normalized(title).replace(/(…|\.\.\.)$/, ""))

const normalized = (text: string): string => text.replace(/\s+/g, " ").trim()
