import { isDeepStrictEqual } from "node:util"

import { commandText } from "./question-fields.mjs"

const command = spec("Command", "Allow this command to run?", [
  "Allow",
  "Allow for session",
  "Deny"
])
const edits = spec("Edits", "Allow these file edits?", ["Allow", "Deny"])

function spec(header, question, labels) {
  return {
    id: "approval",
    header,
    question,
    allowsOther: false,
    isApproval: true,
    options: labels.map((label) => ({ label }))
  }
}

export function codexApproval(question, message) {
  if (!commandText(message)) return undefined
  if (isDeepStrictEqual(question, command)) return "command"
  if (isDeepStrictEqual(question, edits) && editSummary(message)) return "edits"
  return undefined
}

function editSummary(message) {
  const match = /^Editing ([A-Za-z0-9_.-][A-Za-z0-9_. -]{0,254})(?: \+[1-9][0-9]{0,3} more)?$/.exec(
    message
  )
  if (!match) return false
  const name = match[1]
  if (name.trimEnd() !== name || name.endsWith(".") || name.includes("  ")) return false
  return !/^(?:files|\.env(?:\..*)?|id_(?:rsa|dsa|ed25519|ecdsa)(?:\..*)?|.*\.(?:pem|key|p12|pfx))$/i.test(
    name
  )
}

const descriptions = new Map([
  ["Bash", "Ran "],
  ["Write", "Wrote "],
  ["Read", "Read "],
  ["Edit", "Edited "],
  ["MultiEdit", "Edited "],
  ["WebFetch", "Fetched "],
  ["WebSearch", "Searched for "],
  ["Task", "Agent: "],
  ["Agent", "Agent: "]
])

function claudeSummary(tool, message) {
  if (message === tool) return true
  const prefix = descriptions.get(tool) ?? "Searched for "
  if (typeof message !== "string" || !message.startsWith(prefix)) return false
  const content = message.slice(prefix.length)
  if (!content || content.trim() !== content) return false
  if (tool === "Bash") {
    if (content.length > 80) return false
    if (content === "pwd") return true
  }
  if (tool === "WebFetch") {
    if (!/^https?:\/\/[\w.-]+(?:\/[\w./-]*)?$/i.test(content)) return false
    return URL.canParse(content) && commandText(message.replace("://", " "))
  }
  if (["Edit", "Read", "MultiEdit", "Write"].includes(tool)) {
    if (/[/\\]/.test(content) || !editSummary("Editing " + content)) return false
  }
  return commandText(message)
}

export function claudeApproval(question, message) {
  if (typeof question?.question !== "string") return undefined
  const tool = /^Allow ([A-Za-z][A-Za-z0-9_-]{0,95})\?$/.exec(question.question)?.[1]
  if (!tool || !commandText(tool) || ["AskUserQuestion", "ExitPlanMode"].includes(tool))
    return undefined
  const expected = spec("Permission", "Allow " + tool + "?", ["Allow", "Deny"])
  if (!isDeepStrictEqual(question, expected) || !claudeSummary(tool, message)) return undefined
  return "claude_tool"
}
