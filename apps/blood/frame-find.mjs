import { isUtf8 } from "node:buffer"

import { sharedFlags } from "./frame-actions.mjs"
import { openTab, selectedTab } from "./launch-tab.mjs"

const maxFindBytes = 512
const editorFlags = [...sharedFlags, "no-build", "variant", "tab"]
const findFlags = new Set([...editorFlags, "find-stdin"])
const lineFlags = new Set([...editorFlags, "go-to-line"])
const uuid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i

export function validateEditorCommand(values) {
  const { allowed, option } = editorOptions(values)
  const [command, ...args] = process.argv.slice(2)
  if (command !== "frame") return

  const seen = new Set()
  for (const arg of args) {
    const name = /^--([^=]+)/.exec(arg)?.[1]
    if (!allowed.has(name)) continue
    if (name === "variant") continue
    if (seen.has(name)) throw new Error(`Choose one --${name} for --${option}.`)
    seen.add(name)
  }
}

export async function editorFrame(values, frame, open, input) {
  const { kind, option } = editorOptions(values)
  const tab = selectedTab(values, frame.navigation)
  if ((tab.kind ?? "chat") !== kind)
    throw new Error(`--${option} requires an active chat or file tab.`)
  if (option === "go-to-line") return { ...frame, page: await openTab(tab, open), go_to_line: true }

  const find = await readFind(input)
  const page = await openTab(tab, open)
  return { ...frame, page, find }
}

function editorOptions(values) {
  const option = values["go-to-line"] ? "go-to-line" : "find-stdin"
  const allowed = option === "go-to-line" ? lineFlags : findFlags
  if (!singleFlag(values[option])) throw new Error(`Use --${option} once.`)
  if (!singleFlag(values.worktree)) throw new Error(`Use --worktree once with --${option}.`)
  const kind = targetKind(values.tab)
  if (option === "go-to-line" && kind !== "file")
    throw new Error("--go-to-line requires one --tab file:<pane UUID>.")
  if (!kind)
    throw new Error("--find-stdin requires one --tab with a session UUID or file:<pane UUID>.")
  const conflict = Object.keys(values).find((key) => !allowed.has(key) && values[key] != null)
  if (conflict) throw new Error(`--${option} cannot be used with --${conflict}.`)
  return { kind, allowed, option }
}

function singleFlag(value) {
  if (!Array.isArray(value)) return value === true
  return value.length === 1 && value[0] === true
}

function targetKind(tab) {
  if (typeof tab !== "string") return null
  if (uuid.test(tab)) return "chat"
  return tab.startsWith("file:") && uuid.test(tab.slice(5)) ? "file" : null
}

async function readFind(input) {
  if (input.isTTY) throw new Error("Pipe or redirect UTF-8 text to --find-stdin.")

  const bytes = await readBytes(input)
  if (!bytes?.length) throw new Error(`Expected 1 to ${maxFindBytes} bytes on --find-stdin.`)
  if (!isUtf8(bytes)) throw new Error("--find-stdin requires valid UTF-8.")

  const query = bytes.toString("utf8")
  const invalid = !query.trim() || /[\p{Cc}\u2028\u2029]/u.test(query)
  if (invalid) throw new Error("--find-stdin requires a nonblank single line without controls.")
  return query
}

async function readBytes(input) {
  const bytes = Buffer.alloc(maxFindBytes)
  let size = 0
  try {
    for await (const chunk of input) {
      if (!(chunk instanceof Uint8Array) || size + chunk.byteLength > maxFindBytes) return null
      bytes.set(chunk, size)
      size += chunk.byteLength
    }
  } catch {
    throw new Error("Could not read --find-stdin.")
  }
  return bytes.subarray(0, size)
}
