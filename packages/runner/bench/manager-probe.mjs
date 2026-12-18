import { subscribe } from "node:diagnostics_channel"
import { appendFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

const flag = process.argv.indexOf("--data-dir")
if (flag > 0 && process.argv[1]?.endsWith("/runner/dist/main.js")) {
  const file = join(process.argv[flag + 1], "kit-activity-" + process.pid + ".jsonl")
  writeFileSync(file, JSON.stringify({ runner: process.pid }) + "\n", { flag: "wx", mode: 0o600 })
  const pending = new Map()
  subscribe("codevisor.harness-kit.activity", ({ agent, activity }) => {
    const counts = pending.get(agent) ?? {}
    counts[activity] = (counts[activity] ?? 0) + 1
    pending.set(agent, counts)
    if (activity === "close") {
      appendFileSync(file, JSON.stringify({ agent, counts }) + "\n")
      pending.delete(agent)
    }
  })
}
