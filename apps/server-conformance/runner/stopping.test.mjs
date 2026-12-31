import { setTimeout as sleep } from "node:timers/promises"

import { says } from "./antigravity-scripts.mjs"
import { init, state } from "./claude-scripts.mjs"
import { begun } from "./muse-scripts.mjs"
import { given } from "./opencode-scripts.mjs"
import { scenariosFor } from "./scenarios.mjs"

const SETTLED_MS = 1000
const isStart = ({ payload }) => payload?.turnState === "started"
const hangsUp = (runner) => runner.close()
const isTerminated = (runner) => void process.kill(runner.process.child.pid, "SIGTERM")

const working = {
  codex: { turns: { "": [{ wait: 5000 }] } },
  goose: { turns: { "": [{ wait: 5000 }] } },
  pi: { turns: { "": [{ wait: 5000 }] } },
  opencode: { turns: { "": [given, { wait: 5000 }] } },
  "muse-code": { turns: { "": [begun, { wait: 5000 }] } },
  antigravity: { turns: { "": [says("Hm"), { wait: 5000 }] } },
  "claude-code": { turns: { "": [init(), state("running"), { wait: 5000 }] } }
}
const sessions = {
  codex: "thread-1",
  goose: "session-1",
  pi: "pi-1",
  opencode: "ses_1",
  "muse-code": "muse-1",
  antigravity: "agy-1"
}

for (const [harness, script] of Object.entries(working)) {
  const { same, open, say, play } = scenariosFor(harness, script, sessions[harness])

  for (const [ending, stop] of Object.entries({
    "hangs up": hangsUp,
    "is told to": isTerminated
  })) {
    same(`leaves a quiet chat alone when the server ${ending}`, {}, async (side) => {
      const opened = await open(side)
      await side.untilQuiet()
      await side.restart(stop)
      return [opened, await side.ask(side.agents.inspectHarness(harness, side.folder))]
    })

    same(`stops a working chat when the server ${ending}`, {}, async (side) => {
      const opened = await open(side)
      const said = say(side, "go")
      await side.untilEvent("the start", isStart)
      await sleep(SETTLED_MS)
      await side.restart(stop)
      return [opened, await said, await side.ask(side.agents.inspectHarness(harness, side.folder))]
    })
  }

  void play(`stops with ${harness}`)
}
