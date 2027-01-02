import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { describe, expect, it, onTestFinished } from "vitest"

import type { ChatBinding } from "./chat-bindings.js"
import type { ShellCommand } from "./runner-shell.js"
import { runnerWork, startOfMachine, WORK_FILE } from "./runner-work.js"

const minute = 60_000
const start = Date.parse("2027-01-02T09:00:00.000Z")
const command: ShellCommand = {
  taskId: "t1",
  command: "make -j8 app",
  description: "Build the app",
  pid: undefined,
  outputPath: "/none",
  startedAt: new Date(start).toISOString(),
  chatId: "chat-1",
  isAwaited: false
}

const sandbox = () => {
  const dataDir = mkdtempSync(join(tmpdir(), "runner-work-"))
  onTestFinished(() => rmSync(dataDir, { recursive: true, force: true }))
  const state = { now: start, machineStartedAt: start - minute }
  const bindings = {
    all: () =>
      ["chat-1", "chat-2"].map((id): readonly [string, ChatBinding] => [
        id,
        { harnessId: "claude-code", cwd: "/work" }
      ])
  }
  const startRunner = (commands: ReadonlyArray<ShellCommand> = []) =>
    runnerWork({
      dataDir,
      bindings,
      commands: () => commands,
      now: () => state.now,
      machineStartedAt: () => state.machineStartedAt,
      work: { lastWorkedAt: async (all) => (all.length === 0 ? undefined : state.now - minute) }
    })
  const saved = (): unknown => JSON.parse(readFileSync(join(dataDir, WORK_FILE), "utf8"))
  const pass = (minutes: number) => (state.now += minutes * minute)
  const restartMachine = () => (state.machineStartedAt = state.now)
  return { startRunner, saved, pass, restartMachine }
}

const listBackground = async (work: ReturnType<typeof runnerWork>, chatId: string) =>
  work.sinkFor(
    chatId,
    async () => undefined
  )({
    kind: "session.updated",
    subjectId: chatId,
    payload: {
      backgroundTasks: [
        {
          id: "b1",
          description: "Run the tests",
          command: "npm test",
          status: "running",
          taskType: "local_bash"
        }
      ]
    }
  })

describe("background work of a cloud runner", () => {
  it("leaves on the disk when a command last worked, for the cloud to read", async () => {
    const { startRunner, saved } = sandbox()
    expect(await startRunner().lastWorkedAt()).toBeNull()
    expect(saved()).not.toHaveProperty("lastWorkedAt")

    await startRunner([command]).lastWorkedAt()

    expect(saved()).toMatchObject({
      lastWorkedAt: new Date(start - minute).toISOString(),
      commands: { "chat-1": ["Build the app: `make -j8 app`"] }
    })
  })

  it("counts a command that somebody waits for as work", async () => {
    const awaited = { ...command, isAwaited: true }
    expect(await sandbox().startRunner([awaited]).lastWorkedAt()).toBe(
      new Date(start).toISOString()
    )
  })

  it("tells each chat what a pause ended, and the others once with their next message", async () => {
    const { startRunner, pass, restartMachine } = sandbox()
    const before = startRunner()
    await listBackground(before, "chat-1")
    pass(45)
    restartMachine()

    const woken = startRunner()
    const ended = woken.endedByPause()

    expect(ended.map(({ chatId }) => chatId)).toEqual(["chat-1"])
    expect(ended[0]?.text).toContain(
      "paused from 2027-01-02T09:00:00.000Z to 2027-01-02T09:45:00.000Z"
    )
    expect(ended[0]?.text).toContain("- Run the tests: `npm test`")
    expect(startRunner().withPauseNote("chat-2", "/compact")).toBe("/compact")
    const again = startRunner()
    expect(again.endedByPause()).toEqual([])
    expect(again.withPauseNote("chat-1", "go on")).toBe("go on")
    expect(again.withPauseNote("chat-2", "go on")).toMatch(/was paused from[^]*\n\ngo on$/)
    expect(again.withPauseNote("chat-2", "and now?")).toBe("and now?")
    expect(startRunner().withPauseNote("chat-2", "later")).toBe("later")
  })

  it("says nothing when only the runner started again, as after its update", async () => {
    const { startRunner, pass } = sandbox()
    await listBackground(startRunner(), "chat-1")
    pass(45)

    const updated = startRunner()

    expect(updated.endedByPause()).toEqual([])
    expect(updated.withPauseNote("chat-2", "go on")).toBe("go on")
  })

  it.runIf(process.platform === "linux")("reads when this machine was started", () => {
    expect(startOfMachine()).toBeLessThanOrEqual(Date.now())
    expect(startOfMachine("/no-such-folder")).toBeUndefined()
  })
})
