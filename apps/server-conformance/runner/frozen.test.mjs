import assert from "node:assert/strict"
import * as fs from "node:fs"
import { setTimeout as sleep } from "node:timers/promises"

import { says } from "./antigravity-scripts.mjs"
import { init, state } from "./claude-scripts.mjs"
import { base } from "./codex-scripts.mjs"
import { begun } from "./muse-scripts.mjs"
import { given } from "./opencode-scripts.mjs"
import { scenariosFor } from "./scenarios.mjs"

const RUNNER_ENDS = "the end of the runner"
const LONGEST_STOP_MS = 12_000
const LONGEST_PAUSE_MS = 4_000
const SETTLED_MS = 1_000
const long = { wait: 25_000 }
const isStart = ({ payload }) => payload?.turnState === "started"
const isEnd = ({ payload }) => payload?.turnState === "ended"

const working = {
  codex: [{ ...base, turns: { "": [long] } }, "thread-1"],
  goose: [
    { hello: { agentCapabilities: { loadSession: true } }, turns: { "": [long] } },
    "session-1"
  ],
  pi: [{ turns: { "": [long] } }, "pi-1"],
  opencode: [{ turns: { "": [given, long] } }, "ses_1"],
  "muse-code": [{ turns: { "": [begun, long] } }, "muse-1"],
  antigravity: [{ turns: { "": [says("Hm"), long] } }, "agy-1"],
  "claude-code": [{ turns: { "": [init(), state("running"), long] } }]
}

const ask = (stop) => async (side) => {
  const { value } = await side.ask(stop(side))
  return value.runtimeState
}
const forRestart = { forRestart: true }
const stops = {
  "Stop in the chat": [LONGEST_STOP_MS, ask(({ agents, session }) => agents.cancel(session))],
  "the pause for an update": [
    LONGEST_PAUSE_MS,
    ask(({ agents, session }) => agents.pauseForRestart(session))
  ],
  "the pause of an open question": [
    LONGEST_PAUSE_MS,
    ask(({ agents, session }) => agents.cancel(session, forRestart))
  ],
  "closing for an update": [
    LONGEST_PAUSE_MS,
    async (side) => {
      await side.ask(side.agents.closeAgentSession(side.session, forRestart))
      return "ended"
    }
  ],
  [RUNNER_ENDS]: [
    LONGEST_PAUSE_MS,
    async (side) => {
      await side.restart((runner) => runner.close())
      return "ended"
    }
  ]
}

const agentProcess = (side) => {
  const notes = fs.readFileSync(`${side.env.FAKE_AGENT_LOG}.playing`, "utf8").trim().split("\n")
  return JSON.parse(notes.at(-1)).pid
}
const isThere = (pid) => {
  try {
    return process.kill(pid, 0)
  } catch {
    return false
  }
}
const freeze = (pid) => {
  process.kill(pid, "SIGSTOP")
  return () => {
    if (isThere(pid)) process.kill(pid, "SIGKILL")
  }
}

for (const [harness, [script, session]] of Object.entries(working)) {
  const { each, open, say, play } = scenariosFor(harness, script, session)

  for (const [name, [longest, stop]] of Object.entries(stops)) {
    const sides = name === RUNNER_ENDS ? ["blood"] : ["node", "blood"]
    each(sides, `${name} ends a frozen agent`, {}, async (side) => {
      await open(side)
      void say(side, "go")
      await side.untilEvent("the start", isStart)
      await sleep(SETTLED_MS)
      const pid = agentProcess(side)
      const clear = freeze(pid)
      try {
        const since = Date.now()
        const outcome = await stop(side)
        const took = Date.now() - since
        console.error(
          `${harness}, ${name} (${side.name}): ${took} ms, ${outcome}, gone ${!isThere(pid)}`
        )
        assert.ok(took < longest, `it took ${took} ms`)
        assert.ok(side.events.every(({ kind }) => kind !== "session.error"))
        if (outcome !== "ended") {
          await side.untilEvent("the end", isEnd)
          assert.equal(side.events.find(isEnd).payload.stopReason, "cancelled")
        }
        const endsLater = harness === "antigravity" && outcome !== "ended"
        if (endsLater) return
        assert.notEqual(outcome, "reusable")
        await side.until("the program is gone", () => !isThere(pid))
        await side.ask(side.agents.cancel(side.session))
      } finally {
        clear()
      }
    })
  }

  void play(`a frozen ${harness}`)
}
