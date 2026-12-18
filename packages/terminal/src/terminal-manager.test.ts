import { describe, expect, it } from "vitest"

import { makeTerminalManager, TerminalError } from "./index.js"
import {
  run,
  makeSpawner,
  inputFrame,
  resizeFrame,
  closeFrame,
  replayedFrames
} from "./test-support.js"

describe("@codevisor/terminal terminal manager", () => {
  it("opens PowerShell in the Windows project folder without a Unix login shell", async () => {
    const spawner = makeSpawner()
    const env = { SystemRoot: "D:\\Windows" }
    const manager = makeTerminalManager({ platform: "win32", env, spawner })
    const cwd = "C:\\Users\\Alex\\My Project"
    await run(manager.createTerminal({ sessionId: "session", cwd, cols: 80, rows: 24 }))

    expect(spawner.requests[0]).toMatchObject({
      cwd,
      shell: "D:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
      env: { TERM: "xterm-256color" }
    })
  })

  it("creates terminals with the default shell and rejects invalid dimensions", async () => {
    const spawner = makeSpawner()
    const manager = makeTerminalManager({ defaultShell: "/bin/zsh", env: {}, spawner })
    const response = await run(
      manager.createTerminal({
        sessionId: "session-1",
        cwd: "/tmp/project",
        cols: 80,
        rows: 24
      })
    )

    expect(response.websocketPath).toBe(`/v1/terminals/${response.terminalId}/socket`)
    expect(spawner.requests[0]).toMatchObject({
      cols: 80,
      cwd: "/tmp/project",
      rows: 24,
      shell: "/bin/zsh"
    })

    for (const [cols, rows] of [
      [0, 24],
      [80, 0]
    ] as const) {
      await expect(
        run(manager.createTerminal({ sessionId: "session-2", cwd: "/tmp/project", cols, rows }))
      ).rejects.toBeInstanceOf(TerminalError)
    }
    expect(spawner.requests).toHaveLength(1)
  })

  it("buffers early process frames and rejects input after an early exit", async () => {
    const spawner = makeSpawner((_request, handlers) => {
      handlers.onOutput("booting")
      handlers.onExit(undefined)
    })
    const manager = makeTerminalManager({ defaultShell: "/bin/sh", env: {}, spawner })

    const terminal = await run(
      manager.createTerminal({
        sessionId: "session-1",
        cwd: "/tmp/project",
        cols: 120,
        rows: 30
      })
    )
    const frames: Array<unknown> = []
    const disconnect = await run(
      manager.connectTerminal(terminal.terminalId, 0, (frame) => {
        if (frame.type !== "size") frames.push(frame)
      })
    )
    disconnect()

    expect(frames).toEqual([
      { type: "output", seq: 1, data: "booting" },
      { type: "exit", seq: 2 }
    ])
    await expect(
      run(manager.handleClientFrame(terminal.terminalId, inputFrame(1, "ignored")))
    ).rejects.toBeInstanceOf(TerminalError)
  })

  it("handles idempotent creation, input, resize, live output, replay, and removal", async () => {
    const spawner = makeSpawner()
    const manager = makeTerminalManager({ defaultShell: "/bin/sh", env: { PATH: "/bin" }, spawner })
    const terminal = await run(
      manager.createTerminal({
        sessionId: "session-2",
        cwd: "/tmp/other",
        cols: 100,
        rows: 40,
        shell: "/bin/bash"
      })
    )
    const firstSink: Array<unknown> = []
    const disconnect = await run(
      manager.connectTerminal(terminal.terminalId, 0, (frame) => {
        if (frame.type !== "size") firstSink.push(frame)
      })
    )

    const sameTerminal = await run(
      manager.createTerminal({
        sessionId: "session-2",
        cwd: "/tmp/other",
        cols: 100,
        rows: 40
      })
    )
    expect(sameTerminal.terminalId).toBe(terminal.terminalId)

    await run(manager.handleClientFrame(terminal.terminalId, inputFrame(1, "ls\n")))
    await run(manager.handleClientFrame(terminal.terminalId, inputFrame(1, "duplicate\n")))
    await run(manager.handleClientFrame(terminal.terminalId, resizeFrame(2, 140, 50)))
    await run(manager.handleClientFrame(terminal.terminalId, resizeFrame(2, 1, 1)))
    spawner.handlers[0]?.onOutput("hello")
    spawner.handlers[0]?.onExit(7)

    const process = spawner.processes[0]
    expect(spawner.requests[0]).toMatchObject({ shell: "/bin/bash", env: { PATH: "/bin" } })
    expect(process?.writes).toEqual(["ls\n"])
    expect(process?.resizes).toEqual([[140, 50]])
    expect(firstSink).toEqual([
      { type: "output", seq: 1, data: "hello" },
      { type: "exit", seq: 2, exitCode: 7 }
    ])
    expect(await run(replayedFrames(manager, terminal.terminalId, 1))).toEqual([
      { type: "exit", seq: 2, exitCode: 7 }
    ])
    const replacement = await run(
      manager.createTerminal({
        sessionId: "session-2",
        cwd: "/tmp/other",
        cols: 100,
        rows: 40
      })
    )
    expect(replacement.terminalId).not.toBe(terminal.terminalId)
    expect(spawner.requests).toHaveLength(2)

    disconnect()
    await expect(
      run(manager.connectTerminal(terminal.terminalId, 0, () => undefined))
    ).rejects.toBeInstanceOf(TerminalError)
    await expect(run(manager.closeTerminal(terminal.terminalId))).rejects.toBeInstanceOf(
      TerminalError
    )

    const stillReplacement = await run(
      manager.createTerminal({
        sessionId: "session-2",
        cwd: "/tmp/other",
        cols: 100,
        rows: 40
      })
    )
    expect(stillReplacement.terminalId).toBe(replacement.terminalId)
    await run(manager.closeTerminal(replacement.terminalId))
    expect(process?.killCount).toBe(0)
    expect(spawner.processes[1]?.killCount).toBe(1)
  })

  it("closing an exited shell leaves the session's replacement mapped", async () => {
    const spawner = makeSpawner()
    const manager = makeTerminalManager({ spawner })
    const exited = await run(
      manager.createTerminal({ sessionId: "session-7", cwd: "/tmp", cols: 80, rows: 24 })
    )
    const disconnect = await run(manager.connectTerminal(exited.terminalId, 0, () => undefined))
    spawner.handlers[0]?.onExit(0)
    const replacement = await run(
      manager.createTerminal({ sessionId: "session-7", cwd: "/tmp", cols: 80, rows: 24 })
    )
    await run(manager.closeTerminal(exited.terminalId))
    disconnect()
    expect(
      (
        await run(
          manager.createTerminal({ sessionId: "session-7", cwd: "/tmp", cols: 80, rows: 24 })
        )
      ).terminalId
    ).toBe(replacement.terminalId)
  })

  it("reaps a shell that exits with no client attached and stops persisting it", async () => {
    const spawner = makeSpawner()
    const manager = makeTerminalManager({ spawner })
    const terminal = await run(
      manager.createTerminal({ sessionId: "session-6", cwd: "/tmp", cols: 80, rows: 24 })
    )
    expect(manager.snapshotTerminals().terminals).toHaveLength(1)
    spawner.handlers[0]?.onExit(0)
    await expect(run(replayedFrames(manager, terminal.terminalId))).rejects.toBeInstanceOf(
      TerminalError
    )
    expect(manager.snapshotTerminals().terminals).toEqual([])
  })

  it("kills terminals from client close frames and reports missing terminals", async () => {
    const spawner = makeSpawner()
    const manager = makeTerminalManager({ spawner })
    const terminal = await run(
      manager.createTerminal({
        sessionId: "session-3",
        cwd: "/tmp/project",
        cols: 80,
        rows: 24
      })
    )

    await run(manager.handleClientFrame(terminal.terminalId, closeFrame(1)))
    expect(spawner.processes[0]?.killCount).toBe(1)
    await expect(run(replayedFrames(manager, "missing"))).rejects.toBeInstanceOf(TerminalError)
    await expect(run(manager.closeTerminal("missing"))).rejects.toBeInstanceOf(TerminalError)
  })

  it("closes the live terminal for a session and reports sessions without one", async () => {
    const spawner = makeSpawner()
    const manager = makeTerminalManager({ spawner })

    expect(await run(manager.closeTerminalForSession("session-5"))).toBe(false)

    const terminal = await run(
      manager.createTerminal({
        sessionId: "session-5",
        cwd: "/tmp/project",
        cols: 80,
        rows: 24
      })
    )

    expect(await run(manager.closeTerminalForSession("session-5"))).toBe(true)
    expect(spawner.processes[0]?.killCount).toBe(1)
    await expect(run(replayedFrames(manager, terminal.terminalId))).rejects.toBeInstanceOf(
      TerminalError
    )
    const replacement = await run(
      manager.createTerminal({
        sessionId: "session-5",
        cwd: "/tmp/project",
        cols: 80,
        rows: 24
      })
    )
    expect(replacement.terminalId).not.toBe(terminal.terminalId)

    spawner.handlers[1]?.onExit(0)
    expect(await run(manager.closeTerminalForSession("session-5"))).toBe(false)
    expect(spawner.processes[1]?.killCount).toBe(0)
    expect(await run(manager.closeTerminalForSession("session-5"))).toBe(false)
  })
})
