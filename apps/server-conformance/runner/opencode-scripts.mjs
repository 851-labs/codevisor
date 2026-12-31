import { isEnd } from "./scenarios.mjs"

export const event = (type, data = {}, more = {}) => ({ event: type, data, ...more })
export const given = { deliver: "input" }
export const steered = { deliver: "steer" }
export const until = (name) => ({ until: name })

export const says = (delta, id = "msg_a", more = {}) =>
  event("session.text.delta", { assistantMessageID: id, delta }, more)
export const stepEnded = (more = {}) =>
  event("session.step.ended", {
    finish: "stop",
    tokens: { input: 100, output: 20, reasoning: 5, cache: { read: 30, write: 2 } },
    ...more
  })
export const ended = (terminal = "succeeded", data = {}, more = {}) =>
  event(`session.execution.${terminal}`, data, more)

export const turn = (...moves) => [given, ...moves, stepEnded(), ended()]
export const base = { turns: { "": turn(says("Hello")) } }

export const untilEnded = (side, count = 1) => side.untilEvent("the turn ends", isEnd, count)
export const untilSaid = (side, text) =>
  side.untilEvent(`"${text}" is said`, ({ payload }) => payload?.content?.text === text)
export const untilHeard = (side, path, count = 1) => side.untilAsked(path, count)

export const session = "/api/session/ses_1"
