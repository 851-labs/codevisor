import { writeFileSync } from "node:fs"

import { buildExecutionSource } from "../../../../packages/automation/dist/code-executor-source.js"
import { buildComputerUseReplSource } from "../../../../packages/automation/dist/computer-use-repl-source.js"

const MARK = "__codevisorBody__"

const templateOf = (source) => {
  const [before, after] = source.split(new RegExp(`(?:return \\(${MARK}\\);|${MARK})`))
  return { before, after }
}

const templates = {
  execute: templateOf(buildExecutionSource(MARK)),
  computer: templateOf(buildComputerUseReplSource(MARK)),
  browser: templateOf(buildExecutionSource(MARK, true))
}

writeFileSync(
  new URL("templates.json", import.meta.url),
  `${JSON.stringify(templates, undefined, 2)}\n`
)
