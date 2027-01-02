import { mkdirSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

import { done, models, notify, startedItem } from "../runner/codex-scripts.mjs"

const fake = fileURLToPath(new URL("../runner/fake-codex.mjs", import.meta.url))

const says = (text) => notify("item/agentMessage/delta", { itemId: "$turn-message", delta: text })
const answers = (text) => [
  startedItem({ type: "agentMessage", id: "$turn-message" }),
  says(text),
  done()
]

const script = {
  uniqueIds: true,
  models,
  title: [done()],
  turns: {
    hello: answers("It is done."),
    long: [startedItem({ type: "agentMessage", id: "$turn-message" }), says("Still working")],
    fail: [done({ status: "failed", error: { message: "This one fails" } })],
    one: answers("Heard one."),
    "one, changed": answers("Heard one, changed."),
    three: answers("Heard three."),
    "": answers("Heard about it.")
  },
  responses: {
    "account/read": { result: { account: null, requiresOpenaiAuth: false } },
    "turn/interrupt": { after: [done({ status: "interrupted" })] }
  }
}

export const putCodexIn = (home) => {
  const bin = join(home, "bin")
  const log = join(home, "codex.log")
  mkdirSync(bin, { recursive: true })
  rmSync(log, { force: true })
  writeFileSync(join(bin, "codex.json"), JSON.stringify(script))
  const program = [
    "#!/bin/sh",
    `FAKE_AGENT_SCRIPT="${bin}/codex.json" FAKE_AGENT_LOG="${log}" exec "${process.execPath}" "${fake}" "$@"`
  ]
  writeFileSync(join(bin, "codex"), `${program.join("\n")}\n`, { mode: 0o755 })
  writeFileSync(join(bin, "shell"), "#!/bin/sh\nexec /usr/bin/env\n", { mode: 0o755 })
}
