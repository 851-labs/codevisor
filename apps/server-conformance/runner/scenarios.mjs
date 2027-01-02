import assert from "node:assert/strict"
import { describe, test } from "node:test"

import { onEach, sameOnBoth } from "./agents.mjs"

export const isEnd = ({ payload }) => payload?.turnState === "ended"
export const isQuestion = ({ payload }) => payload?.sessionUpdate === "question"
export const questionId = (side, at = 0) => side.events.filter(isQuestion)[at].payload.questionId
export const sleepAWhile = () => new Promise((resolve) => setTimeout(resolve, 150))

const patientListing = { modelListTimeoutMs: 30_000 }

export const gateway = { name: "codevisor", url: "http://127.0.0.1:1/mcp", bearerToken: "secret" }

export const scenariosFor = (harness, base, session) => {
  const scenarios = []

  const same = (name, script, act) => {
    scenarios.push({ name, play: () => sameOnBoth(harness, { ...base, ...script }, act) })
  }
  const each = (sides, name, script, act) => {
    scenarios.push({ name, play: () => onEach(sides, harness, { ...base, ...script }, act) })
  }
  const open = async (side, options = patientListing) => {
    const opened = await side.ask(
      side.agents.createAgentSession(harness, side.folder, side.sink, undefined, undefined, options)
    )
    side.session = session ?? opened.value
    await side.untilQuiet()
    return opened
  }
  const say = async (side, text, more = {}) => {
    const answered = await side.ask(side.agents.prompt(side.session ?? session, { text, ...more }))
    await side.untilQuiet()
    return answered
  }
  const conversation = (name, script, act) =>
    same(name, script, async (side) => {
      const opened = await open(side)
      const rest = await act(side)
      await side.untilQuiet()
      assert.notEqual(side.events.length, 0, `${side.name} reported nothing`)
      return { opened, rest }
    })
  const play = (title) =>
    describe(title, { concurrency: 3 }, () => {
      for (const scenario of scenarios) test(scenario.name, scenario.play)
    })

  return { same, each, open, say, conversation, play }
}
