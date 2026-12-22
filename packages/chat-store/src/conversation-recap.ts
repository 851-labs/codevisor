export const CONVERSATION_RECAP_MAX_CHARS = 24_000

type Message = { readonly role: string; readonly text: string }

export const conversationRecap = (messages: ReadonlyArray<Message>): string => {
  const lines: Array<string> = []
  let remaining = CONVERSATION_RECAP_MAX_CHARS
  for (const message of messages.toReversed()) {
    const text = message.text.trim()
    if (text === "") continue
    const role = message.role === "user" ? "User" : "Assistant"
    const line = `${role}: ${text}\n`
    if (line.length > remaining) {
      if (lines.length === 0) lines.push(role + ": …" + text.slice(-(remaining - role.length - 3)))
      break
    }
    lines.unshift(line)
    remaining -= line.length
  }
  if (lines.length === 0) return ""
  return [
    "<codevisor-earlier-conversation>",
    "The agent couldn't resume this chat's earlier session, so this is a new session. " +
      "Here is the conversation so far, for context:",
    "",
    ...lines,
    "</codevisor-earlier-conversation>"
  ].join("\n")
}
