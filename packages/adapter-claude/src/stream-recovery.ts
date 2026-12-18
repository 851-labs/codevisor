import type { Options as ClaudeOptions } from "@anthropic-ai/claude-agent-sdk"

import { emitBackgroundTasks } from "./background-tasks.js"
import { claudeStartOptions } from "./models.js"
import { cancelClaudePendingQuestions } from "./questions.js"
import { withoutRestartResumeEnv } from "./restart-resume.js"
import { InputQueue, type ClaudeQuery, type ClaudeQueryFn, type ClaudeSession } from "./session.js"
import { pushResumeAfterInterruptionPrompt } from "./turn-recovery.js"

const MAX_STREAM_RECOVERIES = 2
const STREAM_RECOVERY_BACKOFF_MS = 1_000

export interface StreamRecoveryDeps {
  readonly waitForRecovery?: () => Promise<boolean>
  readonly options: ClaudeOptions
  readonly pump: (query: ClaudeQuery) => Promise<void>
  readonly queryFn: ClaudeQueryFn
}

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms)
  })

export const resumeSessionAfterStreamDeath = async (
  session: ClaudeSession,
  deps: StreamRecoveryDeps
): Promise<boolean> => {
  if (session.retired || session.abort.signal.aborted || session.interruptRequested) return false
  if (deps.waitForRecovery) {
    if (!(await deps.waitForRecovery())) return false
  } else {
    if (session.streamRecoveries >= MAX_STREAM_RECOVERIES) return false
    const attempt = session.streamRecoveries
    session.streamRecoveries += 1
    await sleep(STREAM_RECOVERY_BACKOFF_MS * 2 ** attempt)
  }
  if (
    session.retired ||
    session.abort.signal.aborted ||
    !session.turnActive ||
    session.interruptRequested
  )
    return false
  void cancelClaudePendingQuestions(session)
  if (session.backgroundTasks.size > 0) {
    session.backgroundTasks.clear()
    void emitBackgroundTasks(session)
  }
  const {
    extraArgs: startArgs,
    forkSession: _forkSession,
    model: _startModel,
    settings: startSettings,
    env: startEnv,
    ...resumeOptions
  } = deps.options
  const { "session-id": _fresh, ...keptArgs } = startArgs ?? {}
  const nextInput = new InputQueue()
  session.input.end()
  session.input = nextInput
  session.streamEnded = false
  session.q = deps.queryFn({
    prompt: nextInput,
    options: {
      ...resumeOptions,
      ...(startEnv === undefined ? {} : { env: withoutRestartResumeEnv(startEnv) }),
      ...(Object.keys(keptArgs).length === 0 ? {} : { extraArgs: keptArgs }),
      ...claudeStartOptions({
        effort: session.currentEffort,
        model: session.currentModel,
        speed: session.currentSpeed,
        ...(typeof startSettings === "object" && startSettings.skillOverrides !== undefined
          ? { skillOverrides: startSettings.skillOverrides }
          : {})
      }),
      resume: session.sdkSessionId
    }
  })
  deps.pump(session.q).catch(() => undefined)
  pushResumeAfterInterruptionPrompt(session)
  return true
}
