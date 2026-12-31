import { persistentCell } from "./cells.mjs"
import { checkReadOnly } from "./read-only.mjs"
import { scriptBody } from "./script.mjs"
import templates from "./templates.json"

const BODIES = { execute: scriptBody, computer: persistentCell, browser: persistentCell }

globalThis.desk = (post) => (text, problem) => {
  const { kind, code } = JSON.parse(text)
  if (kind === "failed") post(`-${messageOf(problem)}`)
  else if (kind === "inspect") post(`+${inspected(code)}`)
  else post(`+${wrapped(kind, code)}`)
}

const wrapped = (kind, code) => {
  const { before, after } = templates[kind]
  return `${before}${BODIES[kind](code)}${after}`
}

const inspected = (code) => {
  checkReadOnly(code)
  return code
}

const messageOf = (problem) => problem?.message || String(problem)
