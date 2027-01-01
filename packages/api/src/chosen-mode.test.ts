import { describe, expect, it } from "vitest"

import {
  followsAgentMode,
  modeAfterPlan,
  modeForStartedAgent,
  offeredMode,
  withChosenMode
} from "./chosen-mode.js"
import type { CanonicalModeId, SessionModeState } from "./session-config.js"

const modes: SessionModeState = {
  currentModeId: "full",
  availableModes: [
    { id: "plan", name: "Plan", canonicalId: "plan" },
    { id: "look", name: "Read-only", canonicalId: "readOnly" },
    { id: "careful", name: "Ask", canonicalId: "ask" },
    { id: "edits", name: "Accept edits", canonicalId: "autoEdit" },
    { id: "full", name: "Full access", canonicalId: "fullAccess" }
  ]
}

const runningIn = (currentModeId: string): SessionModeState => ({ ...modes, currentModeId })

const modeAfterPlanning = (chosen: Readonly<Record<string, string>>, running: string) =>
  modeAfterPlan(withChosenMode(chosen, runningIn(running), "plan"), runningIn("plan"))

describe("leaving Plan", () => {
  it("returns to the mode the chat had before", () => {
    expect(modeAfterPlanning({ mode: "look" }, "look")).toBe("look")
    expect(modeAfterPlanning({}, "careful")).toBe("careful")
  })

  it("returns to the earlier mode when Plan was chosen twice", () => {
    const planned = withChosenMode({ mode: "look" }, runningIn("look"), "plan")
    const again = withChosenMode(planned, runningIn("plan"), "plan")

    expect(modeAfterPlan(again, runningIn("plan"))).toBe("look")
  })

  it("returns an agent that may only ask to the harness's own mode for that", () => {
    expect(modeAfterPlanning({ mode: "access:ask" }, "full")).toBe("look")
  })

  it("goes to full access, or the first mode that works, when nothing was chosen before", () => {
    const withoutFull = {
      ...runningIn("plan"),
      availableModes: modes.availableModes.filter(({ id }) => id !== "full")
    }

    expect(modeAfterPlan(undefined, runningIn("plan"))).toBe("full")
    expect(modeAfterPlan(undefined, withoutFull)).toBe("look")
  })

  it("changes nothing in a chat that isn't planning", () => {
    expect(modeAfterPlan({ mode: "look" }, runningIn("look"))).toBeUndefined()
  })
})

describe("a mode the agent announces", () => {
  it("is followed into Plan and back to the mode before it", () => {
    const planning = followsAgentMode({ mode: "look" }, runningIn("look"), "plan")
    const working = followsAgentMode(planning, runningIn("plan"), "full")

    expect(planning?.mode).toBe("plan")
    expect(working).toEqual({ mode: "look" })
  })

  it("doesn't replace the person's choice, and stores nothing where nobody chose", () => {
    expect(followsAgentMode({ mode: "look" }, runningIn("look"), "full")).toBeUndefined()
    expect(followsAgentMode({ model: "a" }, runningIn("full"), "plan")).toBeUndefined()
  })
})

const theirs = (...accesses: ReadonlyArray<CanonicalModeId>): SessionModeState => ({
  currentModeId: "fullAccess",
  availableModes: accesses.map((access) => ({ id: access, name: access, canonicalId: access }))
})

describe("the mode of an agent that an agent starts", () => {
  it("is the starter's own on the same harness, and asks first when the starter plans", () => {
    expect(modeForStartedAgent({ mode: "careful" }, modes, true)).toBe("careful")
    expect(modeForStartedAgent(undefined, modes, true)).toBeUndefined()
    const planned = modeForStartedAgent({ mode: "plan" }, modes, true)
    expect(offeredMode(modes, planned!)).toBe("look")
  })

  it.each([
    { chosen: "careful", offered: theirs("readOnly", "ask", "fullAccess"), starts: "readOnly" },
    { chosen: "look", offered: theirs("ask", "fullAccess"), starts: "ask" },
    { chosen: "look", offered: theirs("autoEdit", "fullAccess"), starts: undefined },
    { chosen: "edits", offered: theirs("readOnly", "ask", "fullAccess"), starts: "ask" },
    { chosen: "edits", offered: theirs("ask", "autoEdit", "fullAccess"), starts: "autoEdit" },
    { chosen: "unknown", offered: theirs("ask", "fullAccess"), starts: "ask" }
  ])("has no more rights than $chosen on another harness", ({ chosen, offered, starts }) => {
    const mode = modeForStartedAgent({ mode: chosen }, modes, false)

    expect(offeredMode(offered, mode!)).toBe(starts)
  })

  it("is left to the other harness when the starter has full access", () => {
    expect(modeForStartedAgent({ mode: "full" }, modes, false)).toBeUndefined()
  })
})
