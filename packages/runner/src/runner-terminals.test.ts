import type { TerminalServerFrame } from "@codevisor/api"
import {
  makeTerminalManager,
  type TerminalTitleListener,
  type TerminalTitleStatus
} from "@codevisor/terminal"
import { Effect } from "effect"
import { afterEach, describe, expect, it, vi } from "vitest"

import {
  connectedRunner,
  fakeSpawner,
  idleRuntime,
  run,
  type FakeSpawner,
  type FixtureOptions
} from "./test-support.js"

const pane = { sessionId: "chat:pane", cwd: "/w", cols: 80, rows: 24 }

const fixtureWith = (options: FixtureOptions = {}) => {
  const spawners: FakeSpawner[] = []
  const fixture = connectedRunner(idleRuntime, {
    makeTerminals: (host) => {
      const spawner = fakeSpawner()
      spawners.push(spawner)
      return makeTerminalManager({ spawner, launchEnvironment: host.terminalEnvironment })
    },
    ...options
  })
  return { ...fixture, spawners }
}

const settle = () => new Promise<void>((resolve) => setImmediate(resolve))

const connected = async (
  terminals: ReturnType<typeof fixtureWith>["terminals"],
  terminalId: string,
  lost?: () => void
) => {
  const frames: TerminalServerFrame[] = []
  const disconnect = await run(
    terminals.connectTerminal(terminalId, 0, (frame) => frames.push(frame), lost)
  )
  await settle()
  return { frames, disconnect }
}

afterEach(() => {
  vi.useRealTimers()
})

describe("terminals in the runner", () => {
  it("streams a terminal's output to the server and types its input in order", async () => {
    const fixture = fixtureWith()
    const { terminalId } = await run(fixture.terminals.createTerminal(pane))
    const shell = fixture.spawners[0]?.processes[0]
    const { frames, disconnect } = await connected(fixture.terminals, terminalId)

    shell?.handlers.onOutput("$ ")
    await Promise.all(
      ["l", "s", "\r"].map((data, index) =>
        run(
          fixture.terminals.handleClientFrame(terminalId, {
            type: "input",
            clientId: "mac",
            clientSeq: index + 1,
            data
          })
        )
      )
    )
    await settle()
    disconnect()
    shell?.handlers.onOutput("after disconnect")
    await settle()

    expect(frames).toEqual([
      { type: "size", seq: 0, cols: 80, rows: 24 },
      { type: "output", seq: 1, data: "$ " }
    ])
    expect(shell?.writes.filter((data) => ["l", "s", "\r"].includes(data))).toEqual([
      "l",
      "s",
      "\r"
    ])
  })

  it("starts terminals with the server's environment", async () => {
    const spawner = fakeSpawner()
    const fixture = fixtureWith({
      terminalEnvironment: (env) => Promise.resolve({ ...env, DISPLAY: ":3" }),
      makeTerminals: (host) =>
        makeTerminalManager({ spawner, launchEnvironment: host.terminalEnvironment })
    })
    const requested = vi.spyOn(spawner, "spawn")

    await run(fixture.terminals.createTerminal(pane))

    expect(requested.mock.calls[0]?.[0].env.DISPLAY).toBe(":3")
  })

  it("runs an external terminal's process on the server and shows its output", async () => {
    const fixture = fixtureWith()
    const stop = vi.fn(() => Promise.resolve())
    const handle = fixture.terminals.registerExternalTerminal(
      { sessionId: "harness-lifecycle:codex", normalizeNewlines: true },
      { write: () => undefined, resize: () => undefined, kill: () => undefined, stop }
    )
    handle.output("installing\n")
    handle.exit(0)

    const { frames } = await connected(fixture.terminals, handle.terminalId)
    const closed = await run(fixture.terminals.closeTerminalForSession("harness-lifecycle:codex"))

    expect(handle.response.websocketPath).toBe(`/v1/terminals/${handle.terminalId}/socket`)
    expect(frames).toMatchObject([
      { type: "size" },
      { type: "output", seq: 1, data: "installing\r\n" },
      { type: "exit", seq: 2, exitCode: 0 }
    ])
    expect(closed).toBe(false)
    expect(stop).toHaveBeenCalledOnce()
  })

  it("publishes title changes, and clears them when the runner stops", async () => {
    const listeners: TerminalTitleListener[] = []
    const fixture = fixtureWith({
      makeTerminals: () => ({
        ...makeTerminalManager({ spawner: fakeSpawner() }),
        subscribeTitles: (listener) => {
          listeners.push(listener)
          return () => undefined
        }
      })
    })
    const titles: Array<readonly [string, TerminalTitleStatus]> = []
    fixture.terminals.subscribeTitles((sessionId, status) => titles.push([sessionId, status]))
    await fixture.runner.started

    listeners[0]?.("chat:pane", { title: "vim", activity: "working" })
    listeners[0]?.("chat:other", { title: undefined, activity: undefined })
    await settle()
    fixture.runners[0]?.stop()
    await settle()

    expect(titles).toEqual([
      ["chat:pane", { title: "vim", activity: "working" }],
      ["chat:other", { title: undefined, activity: undefined }],
      ["chat:pane", { title: undefined, activity: undefined }]
    ])
  })

  it("drops a client's connection when the runner stops, and serves it from a new runner", async () => {
    const fixture = fixtureWith()
    const { terminalId } = await run(fixture.terminals.createTerminal(pane))
    const lost = vi.fn()
    await connected(fixture.terminals, terminalId, lost)

    fixture.runners[0]?.stop()
    await settle()
    const reconnect = run(Effect.flip(fixture.terminals.connectTerminal(terminalId, 0, () => {})))

    expect(lost).toHaveBeenCalledOnce()
    await expect(reconnect).resolves.toMatchObject({
      message: `Terminal not found: ${terminalId}`
    })
    expect(fixture.runners).toHaveLength(2)
  })

  it("starts a new runner by itself after one stops", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    const fixture = fixtureWith()
    await fixture.runner.started

    fixture.runners[0]?.stop()
    await settle()
    expect(fixture.runners).toHaveLength(1)
    vi.advanceTimersByTime(1_000)

    expect(fixture.runners).toHaveLength(2)
  })

  it("reports restoring saved terminals before the runner is started", async () => {
    const progress: Array<readonly [number, number]> = []
    const fixture = fixtureWith({
      onTerminalsRestoring: (completed, total) => progress.push([completed, total]),
      makeTerminals: (host) => {
        host.restoringTerminals(0, 2)
        host.restoringTerminals(2, 2)
        return makeTerminalManager({ spawner: fakeSpawner() })
      }
    })

    await fixture.runner.started

    expect(progress).toEqual([
      [0, 2],
      [2, 2]
    ])
  })

  it("saves and hangs up terminals when the server stops them, without starting a runner", async () => {
    const stopTerminals = vi.fn()
    const fixture = fixtureWith({ stopTerminals })
    await fixture.runner.started

    await fixture.runner.stopTerminals()
    fixture.runner.close()
    await fixture.runner.stopTerminals()

    expect(stopTerminals).toHaveBeenCalledOnce()
    expect(fixture.runners).toHaveLength(1)
  })
})
