import {
  listProcessIdentities,
  ownedProcesses,
  stopProcesses,
  watchOwnedProcesses,
  type ProcessIdentity
} from "@codevisor/processes"
import { Option, Schema } from "effect"

export const REAP_GRACE_MS = 2_000

const OwnedProcesses = Schema.Struct({
  type: Schema.Literal("processes"),
  processes: Schema.Array(
    Schema.Struct({
      pid: Schema.Number,
      ppid: Schema.Number,
      pgid: Schema.Number,
      startedAt: Schema.String,
      state: Schema.String
    })
  )
})

const decodeOwnedProcesses = Schema.decodeUnknownOption(OwnedProcesses)

export const reportOwnedProcesses = (send: (message: object) => void): (() => void) =>
  watchOwnedProcesses(() => send({ type: "processes", processes: ownedProcesses() }))

export const ownedProcessesIn = (message: unknown): ReadonlyArray<ProcessIdentity> | undefined =>
  Option.getOrUndefined(decodeOwnedProcesses(message))?.processes

export interface ReapSystem {
  readonly list: () => Promise<ReadonlyArray<ProcessIdentity>>
  readonly stop: (
    processes: ProcessIdentity[],
    options: { readonly graceMs: number }
  ) => Promise<void>
}

const nativeSystem: ReapSystem = { list: listProcessIdentities, stop: stopProcesses }

export const reapRunnerProcesses = async (
  runnerPid: number,
  owned: ReadonlyArray<ProcessIdentity>,
  system: ReapSystem = nativeSystem
): Promise<void> => {
  const group = (await system.list()).filter(
    (entry) => entry.pgid === runnerPid && !entry.state.startsWith("Z")
  )
  await system.stop([...owned, ...group], { graceMs: REAP_GRACE_MS })
}
