import { describe, expect, it } from "vitest"

import { makeBackgroundWork, programCommand, type BackgroundCommand } from "./background-work.js"
import type { RunningProcess } from "./process-usage.js"

const minute = 60_000
const hour = 60 * minute
const start = Date.parse("2027-01-02T09:00:00.000Z")
const output = "/tmp/agent/tasks/build1.output"
const listed: BackgroundCommand = {
  id: "build1",
  startedAt: start,
  lastTurnAt: start,
  process: { kind: "listed" }
}

const machine = () => {
  const state = { now: start, cpuSeconds: 0, writtenAt: 0 }
  const table = (): ReadonlyArray<RunningProcess> => [
    { pid: 10, parent: 1, name: "sh", cpuSeconds: 0, writesTo: [output] },
    { pid: 11, parent: 10, name: "cc1plus", cpuSeconds: state.cpuSeconds, writesTo: ["pipe:[1]"] },
    { pid: 99, parent: 1, name: "node", cpuSeconds: state.now, writesTo: ["/dev/null"] }
  ]
  const work = makeBackgroundWork({
    now: () => state.now,
    processes: async () => table(),
    writtenAt: async () => state.writtenAt
  })
  const pass = (minutes: number, cpuSeconds = 0) => {
    state.now += minutes * minute
    state.cpuSeconds += cpuSeconds
  }
  return { state, work, pass }
}

describe("background work", () => {
  it("is nothing without a background command", async () => {
    expect(await machine().work.lastWorkedAt([])).toBeUndefined()
  })

  it("follows a command that computes without a word, in a program that it started", async () => {
    const { state, work, pass } = machine()
    for (let asked = 0; asked < 60; asked += 1) {
      await work.lastWorkedAt([listed])
      pass(2, 30)
    }
    expect(await work.lastWorkedAt([listed])).toBe(state.now)
  })

  it("follows a command that only writes output", async () => {
    const { state, work, pass } = machine()
    await work.lastWorkedAt([listed])
    pass(40)
    state.writtenAt = state.now - minute
    expect(await work.lastWorkedAt([listed])).toBe(state.now - minute)
  })

  it("doesn't count a server that only waits", async () => {
    const { work, pass } = machine()
    for (let asked = 0; asked < 30; asked += 1) {
      await work.lastWorkedAt([listed])
      pass(2, 0.5)
    }
    expect(await work.lastWorkedAt([listed])).toBe(start)
  })

  it("lets a working command keep the machine for twelve hours after the last turn, no longer", async () => {
    const { state, work, pass } = machine()
    for (let asked = 0; asked < 13 * 30; asked += 1) {
      await work.lastWorkedAt([listed])
      pass(2, 60)
    }
    const pausesAfter = 30 * minute
    expect(await work.lastWorkedAt([listed])).toBe(start + 12 * hour - pausesAfter)
    const talked = { ...listed, lastTurnAt: state.now }
    expect(await work.lastWorkedAt([talked])).toBe(state.now)
  })

  it("counts what Codex started, which doesn't list it, and not Codex itself", async () => {
    const working = { pid: 7, parent: 5, name: "make", writesTo: [] }
    const codex = { pid: 5, parent: 1, name: "codex", writesTo: [] }
    const lastWorkedWith = async (codexSeconds: number, startedSeconds: number) => {
      let now = start
      const at = (cpuSeconds: number) => (cpuSeconds * (now - start)) / (2 * minute)
      const work = makeBackgroundWork({
        now: () => now,
        processes: async () => [
          { ...codex, cpuSeconds: at(codexSeconds) },
          { ...working, cpuSeconds: at(startedSeconds) }
        ]
      })
      await work.lastWorkedAt([programCommand("codex", start)])
      now += 2 * minute
      return work.lastWorkedAt([programCommand("codex", start)])
    }

    expect(await lastWorkedWith(60, 0)).toBe(start)
    const alone = makeBackgroundWork({ processes: async () => [{ ...codex, cpuSeconds: 9 }] })
    expect(await alone.lastWorkedAt([programCommand("codex", start)])).toBeUndefined()
    expect(await lastWorkedWith(0, 60)).toBe(start + 2 * minute)
  })

  it("counts an agent's own helper for as long as it is listed", async () => {
    const { state, work, pass } = machine()
    pass(50)
    const helper: BackgroundCommand = { ...listed, id: "helper", process: { kind: "agent" } }
    expect(await work.lastWorkedAt([helper])).toBe(state.now)
  })
})
