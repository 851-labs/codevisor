import { randomUUID } from "node:crypto"

import {
  answersIfDefined,
  COMPACT_COMMAND,
  compactRequest,
  FORK_COMMAND,
  normalizePromptInput,
  questionReplyText,
  sessionSkills,
  sessionUpdateFirstPayloads,
  withAttachmentNotes,
  type CompactRequest,
  type PromptInput,
  type QuestionAnswer,
  type QuestionResolution,
  type RuntimeEmit
} from "@codevisor/agent-runtime"
import type { EventKind, SessionConfigOption, SessionSkill, SessionSkills } from "@codevisor/api"

import type { PiClient } from "./client.js"
import { makePiEventMapper } from "./events.js"
import {
  configOptions,
  MODEL_OPTION_ID,
  parseModelValue,
  THINKING_OPTION_ID,
  type PiModel
} from "./models.js"
import { dialogQuestion, type PiDialogQuestion } from "./questions.js"
import { failureDetail, piStop } from "./stops.js"
import { errorMessage, record } from "./values.js"

const questionPayloads = sessionUpdateFirstPayloads(answersIfDefined)

export const MINIMUM_PI_VERSION = "0.81.0"

const dismissed: QuestionAnswer = { outcome: "cancelled" }

interface OpenQuestion {
  readonly dialogId: string
  readonly dialog: PiDialogQuestion
}

interface Turn {
  readonly id: string
  readonly initiatedBy: "user" | "agent"
  cancelled: boolean
  resolve?: (result: { stopReason: string }) => void
}

export interface PiSession {
  readonly key: string
  readonly configOptions: () => Array<SessionConfigOption>
  readonly skills: SessionSkills | undefined
  readonly prompt: (input: string | PromptInput) => Promise<{ stopReason: string }>
  readonly steer: (input: string | PromptInput) => Promise<boolean>
  readonly cancel: () => Promise<void>
  readonly setConfigOption: (configId: string, value: string) => Promise<Array<SessionConfigOption>>
  readonly answerQuestion: (questionId: string, answer: QuestionAnswer) => void
  readonly replyToQuestion: (questionId: string, reply: PromptInput) => boolean
  readonly close: () => void
  readonly kill: () => void
}

const piModel = (value: unknown): PiModel | undefined => {
  const model = record(value)
  if (typeof model.id !== "string" || typeof model.provider !== "string") return undefined
  const parsed: {
    id: string
    provider: string
    name?: string
    contextWindow?: number
    reasoning?: boolean
  } = { id: model.id, provider: model.provider }
  if (typeof model.name === "string") parsed.name = model.name
  if (typeof model.contextWindow === "number") parsed.contextWindow = model.contextWindow
  if (typeof model.reasoning === "boolean") parsed.reasoning = model.reasoning
  return parsed
}

const SKILL_PREFIX = "skill:"

const piSkill = (entry: unknown): Array<SessionSkill> => {
  const command = record(entry)
  if (command.source !== "skill" || typeof command.name !== "string") return []
  if (!command.name.startsWith(SKILL_PREFIX)) return []

  let description = ""
  if (typeof command.description === "string") description = command.description.trim()
  let source: SessionSkill["source"]
  if (command.location === "user" || command.location === "project") source = command.location

  return [
    {
      invocation: `/${command.name}`,
      name: command.name.slice(SKILL_PREFIX.length),
      ...(description === "" ? {} : { description }),
      ...(source === undefined ? {} : { source })
    }
  ]
}

export const piSkills = (response: unknown): SessionSkills => {
  const commands = record(response).commands
  return sessionSkills((Array.isArray(commands) ? commands : []).flatMap(piSkill), "/", [
    COMPACT_COMMAND,
    FORK_COMMAND
  ])
}

export const piPrompt = (input: PromptInput): Record<string, unknown> => {
  const attachments = input.attachments ?? []
  const images = attachments.flatMap((attachment) =>
    attachment.kind === "image" && attachment.inline !== undefined
      ? [
          {
            type: "image",
            data: attachment.inline.data.toString("base64"),
            mimeType: attachment.inline.mimeType
          }
        ]
      : []
  )
  const noted = attachments.filter(
    (attachment) => attachment.kind !== "image" || attachment.inline === undefined
  )
  return {
    message: withAttachmentNotes(input.text, noted),
    ...(images.length === 0 ? {} : { images })
  }
}

const compactFields = (request: CompactRequest): Record<string, unknown> =>
  request.instructions === undefined ? {} : { customInstructions: request.instructions }

export const startPiSession = async (client: PiClient, emit: RuntimeEmit): Promise<PiSession> => {
  let models: ReadonlyArray<PiModel> = []
  let model: PiModel | undefined
  let levels: ReadonlyArray<string> = []
  let level: string | undefined
  let turn: Turn | undefined
  let steering = 0
  const questions = new Map<string, OpenQuestion>()
  const mapper = makePiEventMapper(() => model?.contextWindow)
  let key = ""

  const options = () => configOptions({ models, model, levels, level })
  const send = (kind: EventKind, payload: object) => emit({ kind, payload, subjectId: key })

  const startTurn = (initiatedBy: "user" | "agent"): Turn => {
    const started: Turn = { id: randomUUID(), initiatedBy, cancelled: false }
    turn = started
    mapper.startRun()
    void send("session.updated", { initiatedBy, turnId: started.id, turnState: "started" })
    return started
  }

  const resolveQuestion = (
    questionId: string,
    open: OpenQuestion,
    response: Record<string, unknown>,
    resolution: QuestionResolution
  ) => {
    questions.delete(questionId)
    client.respond({ id: open.dialogId, ...response })
    void send(
      "session.output",
      questionPayloads.resolved(questionId, [open.dialog.spec], resolution)
    )
  }

  const openQuestion = (questionId: string): OpenQuestion => {
    const open = questions.get(questionId)
    if (open === undefined) throw new Error(`No pending question: ${questionId}`)
    return open
  }

  const endTurn = async (detail?: string): Promise<void> => {
    const ended = turn
    if (ended === undefined) return
    turn = undefined
    for (const [questionId, open] of questions)
      resolveQuestion(questionId, open, open.dialog.response(dismissed), dismissed)
    const stopReason = ended.cancelled ? "cancelled" : "end_turn"
    const stopDetail = detail ?? failureDetail(ended.cancelled, mapper.outcome())
    await send("session.updated", {
      initiatedBy: ended.initiatedBy,
      stopReason,
      ...(stopDetail === undefined ? {} : piStop(stopDetail)),
      turnId: ended.id,
      turnState: "ended"
    })
    ended.resolve?.({ stopReason })
  }

  const runCompaction = async (started: Turn, request: CompactRequest): Promise<void> => {
    try {
      await client.command("compact", compactFields(request))
      await endTurn()
    } catch (cause) {
      await endTurn(started.cancelled ? undefined : errorMessage(cause))
    }
  }

  const ask = (request: Record<string, unknown>) => {
    const dialog = dialogQuestion(request)
    if (dialog === undefined || typeof request.id !== "string") return
    const questionId = randomUUID()
    questions.set(questionId, { dialogId: request.id, dialog })
    void send(
      "session.output",
      questionPayloads.asked(questionId, [dialog.spec], { message: dialog.message })
    )
  }

  client.onEvent((event) => {
    switch (event.type) {
      case "extension_ui_request":
        ask(event)
        return
      case "agent_start":
        if (turn === undefined) startTurn(steering > 0 ? "user" : "agent")
        break
      case "thinking_level_changed":
        if (typeof event.level === "string") {
          level = event.level
          void send("session.updated", { configOptions: options() })
        }
        break
    }
    for (const mapped of mapper.map(event)) void send(mapped.kind, mapped.payload)
    if (event.type === "agent_settled") void endTurn()
  })
  client.onClose((error) => {
    if (turn?.cancelled === true) {
      void endTurn()
      return
    }
    void send("session.error", { message: error.message })
    void endTurn(error.message)
  })

  const state = record(await client.command("get_state"))
  key = String(state.sessionId)
  model = piModel(state.model)
  level = typeof state.thinkingLevel === "string" ? state.thinkingLevel : undefined
  const available = record(await client.command("get_available_models"))
  models = (Array.isArray(available.models) ? available.models : []).flatMap((entry) => {
    const parsed = piModel(entry)
    return parsed === undefined ? [] : [parsed]
  })
  const thinkingLevels = async (): Promise<ReadonlyArray<string>> => {
    const thinking = record(await client.command("get_available_thinking_levels"))
    return Array.isArray(thinking.levels)
      ? thinking.levels.filter((entry): entry is string => typeof entry === "string")
      : []
  }
  try {
    levels = await thinkingLevels()
  } catch (cause) {
    client.close()
    throw new Error(
      `This version of Pi is too old for Codevisor. Update Pi to ${MINIMUM_PI_VERSION} or newer.`,
      { cause }
    )
  }

  let skills: SessionSkills | undefined
  try {
    skills = piSkills(await client.command("get_commands"))
  } catch {
    skills = undefined
  }

  return {
    key,
    configOptions: options,
    skills,
    prompt: async (input) => {
      const prompt = normalizePromptInput(input)
      const started = startTurn("user")
      const finished = new Promise<{ stopReason: string }>((resolve) => {
        started.resolve = resolve
      })
      const compact = compactRequest(prompt.text)
      if (compact !== undefined) {
        await runCompaction(started, compact)
        return finished
      }
      try {
        const accepted = record(await client.command("prompt", piPrompt(prompt)))
        if (accepted.disposition === "handled") await endTurn()
      } catch (cause) {
        await endTurn(errorMessage(cause))
      }
      return finished
    },
    steer: async (input) => {
      if (turn === undefined || turn.cancelled) return false
      steering += 1
      try {
        const accepted = record(
          await client.command("prompt", {
            ...piPrompt(normalizePromptInput(input)),
            streamingBehavior: "steer"
          })
        )
        return typeof accepted.disposition === "string"
      } catch {
        return false
      } finally {
        steering -= 1
      }
    },
    cancel: async () => {
      if (turn !== undefined) turn.cancelled = true
      await client.command("abort")
    },
    setConfigOption: async (configId, value) => {
      if (configId === MODEL_OPTION_ID) {
        const target = parseModelValue(value)
        if (target === undefined) throw new Error(`Unknown model: ${value}`)
        model = piModel(await client.command("set_model", target)) ?? model
        levels = await thinkingLevels()
        const { thinkingLevel } = record(await client.command("get_state"))
        if (typeof thinkingLevel === "string") level = thinkingLevel
      } else if (configId === THINKING_OPTION_ID) {
        await client.command("set_thinking_level", { level: value })
        level = value
      } else {
        throw new Error(`Pi has no setting named ${configId}`)
      }
      return options()
    },
    answerQuestion: (questionId, answer) => {
      const open = openQuestion(questionId)
      resolveQuestion(questionId, open, open.dialog.response(answer), answer)
    },
    replyToQuestion: (questionId, reply) => {
      const open = openQuestion(questionId)
      const { response, delivered } = open.dialog.replyWithMessage(questionReplyText(reply))
      resolveQuestion(questionId, open, response, { outcome: "replied" })
      return delivered
    },
    close: () => client.close(),
    kill: () => client.kill?.()
  }
}
