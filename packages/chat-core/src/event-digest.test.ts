import { describe, expect, it } from "vitest"

import { mergeEventTexts } from "./event-digest.js"
import {
  execTaskFinishedMessage,
  fromMachine,
  turnEndedMessage,
  waitingForUserMessage
} from "./session-event-messages.js"

const agent = (index: number) => ({ id: `agent-${index}`, title: `Task ${index}` })

const finished = (index: number, finalText = `Reply ${index}. ${"x".repeat(2_000)}`) =>
  turnEndedMessage(agent(index), { stopReason: "end_turn", finalText }, `sub-${index}`).text

const backlog = (count: number) => Array.from({ length: count }, (_, index) => finished(index))

const listedLines = (text: string) => text.split("\n").filter((line) => line.startsWith("- "))

const listedAgents = (text: string) =>
  listedLines(text).map((line) => /agentId="agent-(\d+)"/.exec(line)?.[1])

describe("merging waiting events", () => {
  it("keeps a few events whole and in order", () => {
    const events = [finished(1, "One"), finished(2, "Two"), finished(1, "Three")]

    expect(mergeEventTexts(events)).toBe(events.join("\n\n"))
  })

  it("lists the older ones of a big backlog and keeps the newest whole", () => {
    const events = backlog(200)

    const merged = mergeEventTexts(events)

    const listed = listedAgents(merged).length
    expect(merged.length).toBeLessThan(events.join("\n\n").length / 5)
    expect(merged).toContain(`type="session.digest" count="${listed}"`)
    expect(listedLines(merged)[0]).toBe(
      '- type="session.turn_ended" agentId="agent-0" title="Task 0" stopReason="end_turn"'
    )
    expect(merged.endsWith(["", ...events.slice(listed)].join("\n\n"))).toBe(true)
  })

  it("adds later events to an earlier digest without losing any agent", () => {
    const events = backlog(100)

    const oneByOne = events.reduce((merged, event) => mergeEventTexts([merged, event]))

    expect(oneByOne).toBe(mergeEventTexts(events))
  })

  it("lists only the latest event of an agent", () => {
    const question = waitingForUserMessage(agent(0), "question", undefined).text

    const merged = mergeEventTexts([question, ...backlog(100)])

    expect(listedAgents(merged).filter((id) => id === "0")).toHaveLength(1)
    expect(merged).not.toContain("session.waiting_for_user")
  })

  it("says so when even the list is too long", () => {
    const merged = mergeEventTexts(backlog(2_000))

    expect(merged.length).toBeLessThan(80_000)
    expect(merged).toContain('type="session.digest" count="1986"')
    expect(merged).toContain("agents.list shows every agent")
    expect(listedAgents(merged)[0]).not.toBe("0")
  })

  it("keeps the newest reply whole however long it is", () => {
    const long = finished(2, "y".repeat(50_000))

    const merged = mergeEventTexts([finished(1), long])

    expect(listedAgents(merged)).toEqual(["1"])
    expect(merged).toContain("1 earlier event piled up")
    expect(merged.endsWith(long)).toBe(true)
  })

  it("keeps events whole that can't be looked up again", () => {
    const post = '<codevisor-event type="feed.post" postId="p">\nLook at this\n</codevisor-event>'

    const merged = mergeEventTexts([post, ...backlog(100), post])

    expect(merged.startsWith(`${post}\n\n<codevisor-event type="session.digest"`)).toBe(true)
    expect(merged.endsWith(`\n\n${post}`)).toBe(true)
  })

  it("says which machine an agent is on and where a job's output is", () => {
    const job = execTaskFinishedMessage({
      sessionId: "agent-1",
      outputTail: "done",
      task: {
        taskId: "t-1",
        command: "make",
        description: "Build",
        cwd: "/tmp",
        state: "exited",
        startedAt: "2026-12-30T00:00:00.000Z",
        outputPath: "/tmp/build log.txt"
      }
    })
    const remote = fromMachine(job, { id: "machine-1", name: "Studio" }).text

    const [line] = listedLines(mergeEventTexts([remote, ...backlog(100)]))

    expect(line).toContain('machineId="machine-1"')
    expect(line).toContain('output="/tmp/build log.txt"')
  })
})
