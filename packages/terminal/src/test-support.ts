import type { TerminalClientFrame, TerminalServerFrame } from "@codevisor/api"
import type { ProcessIdentity } from "@codevisor/processes"
import { Effect } from "effect"

import type {
  TerminalError,
  TerminalHandlers,
  TerminalManagerService,
  TerminalProcess,
  TerminalProcessTree,
  TerminalSpawnRequest,
  TerminalSpawner
} from "./index.js"

export const run = <A>(effect: Effect.Effect<A, unknown>): Promise<A> => Effect.runPromise(effect)

export const replayedFrames = (
  manager: TerminalManagerService,
  terminalId: string,
  lastOutputSeq = 0
): Effect.Effect<ReadonlyArray<TerminalServerFrame>, TerminalError> => {
  const frames: Array<TerminalServerFrame> = []
  return Effect.map(
    manager.connectTerminal(terminalId, lastOutputSeq, (frame) => {
      if (frame.type !== "size") frames.push(frame)
    }),
    (disconnect) => {
      disconnect()
      return frames
    }
  )
}

export class FakeProcessTree implements TerminalProcessTree {
  readonly members = new Map<number, ProcessIdentity>()
  readonly cwds = new Map<number, string>()

  async member(pid: number): Promise<ProcessIdentity | undefined> {
    return this.members.get(pid)
  }

  recentlyAlive(process: ProcessIdentity): boolean {
    return this.members.get(process.pid)?.startedAt === process.startedAt
  }

  async cwd(pid: number): Promise<string | undefined> {
    return this.cwds.get(pid)
  }
}

export class FakeProcess implements TerminalProcess {
  readonly tree = new FakeProcessTree()
  readonly writes: Array<string> = []
  readonly resizes: Array<readonly [number, number]> = []
  killCount = 0
  hangUps = 0
  shellInForeground = true

  isShellInForeground(): boolean {
    return this.shellInForeground
  }

  write(data: string): void {
    this.writes.push(data)
  }

  resize(cols: number, rows: number): void {
    this.resizes.push([cols, rows])
  }

  kill(): void {
    this.killCount += 1
  }

  hangUp(): void {
    this.hangUps += 1
  }
}

export const makeSpawner = (
  onSpawn?: (
    request: TerminalSpawnRequest,
    handlers: TerminalHandlers,
    process: FakeProcess
  ) => void
): TerminalSpawner & {
  readonly requests: ReadonlyArray<TerminalSpawnRequest>
  readonly handlers: ReadonlyArray<TerminalHandlers>
  readonly processes: ReadonlyArray<FakeProcess>
} => {
  const requests: Array<TerminalSpawnRequest> = []
  const handlersList: Array<TerminalHandlers> = []
  const processes: Array<FakeProcess> = []
  return {
    requests,
    handlers: handlersList,
    processes,
    spawn: (request, handlers) =>
      Effect.sync(() => {
        const process = new FakeProcess()
        requests.push(request)
        handlersList.push(handlers)
        processes.push(process)
        onSpawn?.(request, handlers, process)
        return process
      })
  }
}

export const inputFrame = (clientSeq: number, data: string): TerminalClientFrame => ({
  type: "input",
  clientId: "test-client",
  clientSeq,
  data
})

export const resizeFrame = (
  clientSeq: number,
  cols: number,
  rows: number
): TerminalClientFrame => ({
  type: "resize",
  clientId: "test-client",
  clientSeq,
  cols,
  rows
})

export const closeFrame = (clientSeq: number): TerminalClientFrame => ({
  type: "close",
  clientId: "test-client",
  clientSeq
})

export type ClientFrameBody = TerminalClientFrame extends infer Frame
  ? Frame extends TerminalClientFrame
    ? Omit<Frame, "clientId" | "clientSeq">
    : never
  : never

export const clientFrame = (
  clientId: string,
  clientSeq: number,
  body: ClientFrameBody
): TerminalClientFrame => ({ ...body, clientId, clientSeq })
