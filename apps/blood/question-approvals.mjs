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
