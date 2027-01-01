import {
  compareFilesRequest,
  listFilesRequest,
  readComparison,
  readFileList,
  SandboxProviderError,
  type CreateSpec,
  type ExecRequest,
  type SandboxFieldValues,
  type SandboxMoving,
  type SandboxPausing,
  type SandboxProvider
} from "@codevisor/sandboxes/core"

import type { MoveChanges } from "./move-lease.js"
import type { SandboxMove } from "./records.js"
import type { SandboxRuntime } from "./services.js"

const POLL_MS = 3000
const STEP_TIMEOUT_MS = 15 * 60 * 1000

type MoveIn<State extends SandboxMove["state"]> = Extract<SandboxMove, { readonly state: State }>

export type MoveProgress = Pick<MoveChanges, "providerMachineId"> & { readonly move: SandboxMove }

export interface MoveJob {
  readonly provider: SandboxProvider
  readonly pausing: SandboxPausing
  readonly moving: SandboxMoving
  readonly original: string
  readonly spec: CreateSpec
  readonly options: SandboxFieldValues
  readonly clock: SandboxRuntime["clock"]
  readonly save: (progress: MoveProgress) => Promise<void>
  readonly stillOwns: () => Promise<void>
  readonly isWanted: () => Promise<boolean>
  readonly log: (line: string) => Promise<void>
}

export const nextStep = async (job: MoveJob, move: SandboxMove): Promise<MoveProgress> => {
  if (move.state === "listing") return { move: await listOriginal(job) }
  if (move.state === "archiving") return { move: await copyOriginal(job, move) }
  if (move.state === "comparing") return compareCopy(job, move)
  return { move }
}

const listOriginal = async (job: MoveJob): Promise<SandboxMove> => {
  const { original } = job
  await job.moving.check(original)

  try {
    await start(job, original)
    const files = readFileList(await run(job, original, listFilesRequest()))
    await job.pausing.pause(original)
    return { state: "archiving", files }
  } catch (cause) {
    await job.pausing.pause(original).catch(() => undefined)
    throw cause
  }
}

const copyOriginal = async (job: MoveJob, move: MoveIn<"archiving">): Promise<SandboxMove> => {
  await until(job, "Daytona didn’t archive the sandbox in time", () =>
    job.moving.archive(job.original)
  )
  const copy = await job.moving.copy(job.original, { anew: move.anew === true })
  return { ...move, state: "comparing", copy }
}

const compareCopy = async (job: MoveJob, move: MoveIn<"comparing">): Promise<MoveProgress> => {
  const { files, copy } = move
  if (!(await hasStarted(job, copy))) {
    await dropCopy(job, copy)
    throw new Error("The copy didn’t start")
  }

  const { result, differences } = readComparison(await run(job, copy, compareFilesRequest(files)))
  if (result === "same") return keepCopy(job, copy)
  if (result === "foreign" && move.anew === undefined)
    return { move: { state: "archiving", files, anew: true } }

  await job.log(["The copy differs from the original:", ...differences].join("\n"))
  await dropCopy(job, copy)
  throw new SandboxProviderError(job.provider.definition.id, copyDiffers)
}

const copyDiffers =
  "The copy of this sandbox wasn’t identical, so the original stays in use. Codevisor will try again."

const keepCopy = async (job: MoveJob, copy: string): Promise<MoveProgress> => {
  await job.stillOwns()
  if (!(await job.isWanted())) await job.pausing.pause(copy)
  return { move: { state: "moved", original: job.original }, providerMachineId: copy }
}

const dropCopy = async (job: MoveJob, copy: string): Promise<void> => {
  await job.stillOwns()
  await job.provider.destroy(copy)
  await job.save({ move: { state: "listing" } })
}

const hasStarted = async (job: MoveJob, copy: string): Promise<boolean> => {
  let state = await stateOf(job, copy)
  await until(job, "The copy didn’t start in time", async () => {
    state = await stateOf(job, copy)
    return state !== "starting"
  })
  if (state === "stopped") await start(job, copy)
  return state !== "gone"
}

const stateOf = async ({ provider }: MoveJob, id: string) => (await provider.status(id)).state

const start = ({ pausing, spec, options }: MoveJob, id: string) =>
  pausing.wake({ providerMachineId: id }, spec, options, "cleanup")

const run = async ({ provider }: MoveJob, id: string, request: ExecRequest): Promise<string> => {
  const { exitCode, stdout, stderr } = await provider.exec(id, request)
  if (exitCode !== 0) throw new Error(`Reading the sandbox’s files failed: ${stderr.trim()}`)
  return stdout
}

const until = async (
  { clock }: MoveJob,
  tooLate: string,
  isDone: () => Promise<boolean>
): Promise<void> => {
  const deadline = clock.now() + STEP_TIMEOUT_MS
  while (!(await isDone())) {
    if (clock.now() >= deadline) throw new Error(tooLate)
    await clock.sleep(POLL_MS)
  }
}
