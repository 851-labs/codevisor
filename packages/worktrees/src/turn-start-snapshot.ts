import { isGitWorkTree, runGit } from "./git.js"
import { captureWorkingTree, heavyGit, withScratchIndex } from "./working-state.js"

export const turnStartRef = "refs/worktree/codevisor/turn-start"

export interface TurnStartOptions {
  readonly env?: NodeJS.ProcessEnv
  readonly signal?: AbortSignal
}

interface Recording {
  readonly finished: Promise<unknown>
  readonly supersede: () => void
}

const recordings = new Map<string, Recording>()

export const recordTurnStartSnapshot = async (
  dir: string,
  { env, signal }: TurnStartOptions = {}
): Promise<boolean> => {
  if (!(await isGitWorkTree(dir))) return false

  const superseded = new AbortController()
  const stop = AbortSignal.any([superseded.signal, ...(signal === undefined ? [] : [signal])])
  const previous = recordings.get(dir)
  previous?.supersede()

  const recorded = afterStopping(previous).then(() => recordUnlessStopped(dir, env, stop))
  const recording: Recording = {
    finished: recorded.catch(() => undefined),
    supersede: () => superseded.abort()
  }
  recordings.set(dir, recording)
  try {
    return await recorded
  } finally {
    if (recordings.get(dir) === recording) recordings.delete(dir)
  }
}

const afterStopping = async (previous: Recording | undefined): Promise<void> => {
  await previous?.finished
}

const recordUnlessStopped = async (
  dir: string,
  env: NodeJS.ProcessEnv | undefined,
  stop: AbortSignal
): Promise<boolean> => {
  if (stop.aborted) return false
  try {
    return await record(dir, env, stop)
  } catch (cause) {
    if (stop.aborted) return false
    throw cause
  }
}

const record = (
  dir: string,
  env: NodeJS.ProcessEnv | undefined,
  signal: AbortSignal
): Promise<boolean> =>
  withScratchIndex(env, async (scratch) => {
    const tree = await captureWorkingTree(dir, scratch, env, signal)
    const head = await runGit(
      "rev-parse",
      ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"],
      dir,
      env
    ).catch(() => undefined)
    const parent = head === undefined ? [] : ["-p", head]
    const commit = await runGit(
      "commit-tree",
      ["commit-tree", tree, ...parent, "-m", "codevisor turn start"],
      dir,
      scratch.env,
      { ...heavyGit, signal }
    )
    if (signal.aborted) return false

    await runGit("update-ref", ["update-ref", turnStartRef, commit], dir, env)
    return true
  })
