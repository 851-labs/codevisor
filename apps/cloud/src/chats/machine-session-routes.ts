import {
  ArchiveAgentRequest,
  CHAT_KEY_HEADER,
  SessionDetail,
  sentByAgentFields,
  sentByAgentOf,
  MarkSessionReadRequest,
  OpenSessionRequest,
  PromptRequest,
  SetQuestionAnswerRequest,
  SetConfigRequest,
  UpdateSessionRequest,
  type OpenSessionResponse,
  type PromptAcceptedResponse,
  type RunnerChatCommand
} from "@codevisor/api"
import { pendingQuestionFromRaw } from "@codevisor/chat-store"
import { chatAddress, chatCipher, ChatKeyRejected } from "@codevisor/cloud-crypto/chat-cipher"
import type { CloudQueries } from "@codevisor/cloud-db"
import { cloudChatItem, cloudChatPrompt } from "@codevisor/cloud-db/schema"
import { and, eq } from "drizzle-orm"
import { Effect, Schema } from "effect"
import { Hono, type Context } from "hono"
import { bodyLimit } from "hono/body-limit"
import { z } from "zod"

import { requireMachine, type MachineEnv } from "../machine-auth.js"
import { answerFailure, SandboxFailure } from "../sandboxes/errors.js"
import { runnerPlugins } from "../sandboxes/runner-plugins.js"
import { sessionBody } from "./chat-body.js"
import { sendCommand } from "./chat-command-routes.js"
import { sessionDetails } from "./chat-details.js"
import { sendChatPrompt } from "./chat-prompt-routes.js"
import { promptQueue } from "./chat-prompts.js"
import { afterCommit, decodedKey } from "./chat-routes.js"
import { changeQueue } from "./machine-queue.js"
import { changeMachineSession, RenameWorkspace } from "./machine-session-changes.js"
import {
  openMachineSession,
  machineNavigation,
  loadSession,
  saveSessionValues,
  sessionEvents,
  sessionSummary,
  sessionTranscript,
  type SessionAccess
} from "./machine-session.js"
import { promptAttachments } from "./prompt-attachments.js"
import { assertOpenAgent } from "./runner-agent-archive.js"
import {
  archiveRunnerAgent,
  runnerAgents,
  runnerAgentAccess,
  claudeToken,
  runnerAgentStatus
} from "./runner-agents.js"
import { readRunnerControls } from "./runner-controls.js"
import { forkRunnerSession } from "./runner-fork.js"

type SessionContext = Context<MachineEnv>
const sessionPath = "/api/machine/sessions/:chatId"
export const machineSessionRoutes = new Hono<MachineEnv>()
machineSessionRoutes.use(
  "/api/machine/sessions/*",
  requireMachine,
  bodyLimit({ maxSize: 2_000_000 })
)

const respond = async (
  c: SessionContext,
  work: (access: SessionAccess, key: Uint8Array) => Promise<unknown>
) => {
  c.header("Cache-Control", "no-store")
  const chatId = c.req.param("chatId") ?? ""
  const key = decodedKey(c.req.header(CHAT_KEY_HEADER))
  if (!key || !z.uuid().safeParse(chatId).success)
    return c.json({ error: "Invalid chat ID or key" }, 400)
  try {
    const cipher = await chatCipher(key)
    const result = await work({ ...c.var.machine, chatId, cipher }, key)
    const sealed = await cipher.seal(
      chatAddress(chatId, "session", c.req.path),
      JSON.stringify(result)
    )
    return c.json({ sealed })
  } catch (cause) {
    if (cause instanceof ChatKeyRejected) return c.json({ error: cause.message }, 403)
    return answerFailure(c, cause)
  }
}

const bodyOf = async <S extends Schema.ConstraintDecoder<unknown>>(
  c: SessionContext,
  schema: S
): Promise<S["Type"]> => {
  const parsed = Schema.decodeUnknownOption(schema)(await c.req.json().catch(() => undefined))
  if (parsed._tag === "None") throw new SandboxFailure(400, "Invalid session request")
  return parsed.value
}

machineSessionRoutes.post(`${sessionPath}/archive`, (c) =>
  respond(c, async (access) => {
    const { callerAgentId } = await bodyOf(c, ArchiveAgentRequest)
    return c.env.DB.transaction((tx) => archiveRunnerAgent(tx, access, callerAgentId))
  })
)

machineSessionRoutes.post(`${sessionPath}/agents`, (c) =>
  respond(c, async (access) =>
    runnerAgents(c.env, c.req.raw, access, await c.req.json().catch(() => undefined))
  )
)

machineSessionRoutes.post(`${sessionPath}/plugins`, (c) =>
  respond(c, async (access) =>
    runnerPlugins(c.env, access, await c.req.json().catch(() => undefined), c.req.raw.signal)
  )
)

machineSessionRoutes.post(`${sessionPath}/agent-access`, (c) =>
  respond(c, async (access) =>
    runnerAgentAccess(
      c.env,
      access,
      await bodyOf(c, Schema.Struct({ rejected: Schema.optional(Schema.String) }))
    )
  )
)

machineSessionRoutes.get(`${sessionPath}/controls`, (c) =>
  respond(c, (access) => c.env.DB.transaction((tx) => readRunnerControls(tx, access)))
)

machineSessionRoutes.post(`${sessionPath}/fork`, (c) =>
  respond(c, (access) => forkRunnerSession(c.env, c.req.raw, access))
)

machineSessionRoutes.post(`${sessionPath}/claude-token`, (c) =>
  respond(c, async (access) =>
    claudeToken(
      c.env,
      access,
      await bodyOf(c, Schema.Struct({ rejected: Schema.optional(Schema.String) }))
    )
  )
)

machineSessionRoutes.get(`${sessionPath}/navigation`, (c) =>
  respond(c, (access) => c.env.DB.transaction((tx) => machineNavigation(tx, access)))
)

machineSessionRoutes.post(`${sessionPath}/rename-workspace`, (c) =>
  respond(c, async (access) => {
    const rename = await bodyOf(c, RenameWorkspace)
    return changeMachineSession(c.env, c.req.raw, access, { kind: "rename-workspace", rename })
  })
)

machineSessionRoutes.get(`${sessionPath}/agent`, (c) =>
  respond(c, (access) =>
    c.env.DB.transaction(async (tx) => {
      const loaded = await loadSession(tx, access, "share")
      return runnerAgentStatus(tx, loaded)
    })
  )
)

machineSessionRoutes.get(`${sessionPath}/detail`, (c) =>
  respond(c, (access) =>
    c.env.DB.transaction(async (tx) => {
      const loaded = await loadSession(tx, access, "share")
      const session = sessionSummary(loaded)
      const page = await sessionTranscript(tx, loaded, undefined, c.req.query("limit"))
      return Schema.decodeUnknownSync(SessionDetail)({
        session,
        conversation: page.items,
        goal: page.goal,
        sessionPlan: page.sessionPlan,
        backgroundTasks: page.backgroundTasks,
        promptQueue: await promptQueue(tx, access.cipher, access.chatId),
        eventCursor: page.eventCursor,
        hasMore: page.hasMore,
        nextBefore: page.nextBefore,
        pendingPlanApproval: session.pendingPlanApproval,
        pendingQuestion: pendingQuestionFromRaw(loaded.values.values.pendingQuestion ?? null)
      })
    })
  )
)

machineSessionRoutes.get(`${sessionPath}/queue`, (c) =>
  respond(c, (access) =>
    c.env.DB.transaction(async (tx) => {
      await loadSession(tx, access, "share")
      return promptQueue(tx, access.cipher, access.chatId)
    })
  )
)

machineSessionRoutes.post(`${sessionPath}/queue`, (c) =>
  respond(c, async (access) => {
    const input: unknown = await c.req.json().catch(() => undefined)
    const { revision, command, response } = await c.env.DB.transaction((tx) =>
      changeQueue(tx, access, input, c.req.query("steerTurn"))
    )
    await afterCommit(c.env, c.req.raw, access, access.cipher, revision, command)
    return response
  })
)

machineSessionRoutes.post(`${sessionPath}/open`, (c) =>
  respond(c, async (access, key) => {
    const request = await bodyOf(c, OpenSessionRequest)
    const result = await c.env.DB.transaction(async (tx) => {
      const { loaded, moved } = await openMachineSession(tx, access, request, key)
      if (loaded.session.projectId.toLowerCase() !== request.session.projectId.toLowerCase()) {
        throw new SandboxFailure(409, "That chat belongs to another project")
      }
      const response: OpenSessionResponse = {
        session: sessionSummary(loaded),
        transcript: await sessionTranscript(
          tx,
          loaded,
          undefined,
          request.transcriptLimit?.toString()
        ),
        runtime: {
          sessionId: loaded.session.agentSessionId ?? loaded.session.id,
          configOptions: [],
          ...(c.req.query("supportsSteering") === "1"
            ? {
                supportsSteering: true,
                ...(loaded.session.harnessId === "claude-code" ? { steersAtNextStep: true } : {})
              }
            : {})
        }
      }
      return { response, moved }
    })
    const { moved, response } = result
    if (moved)
      await afterCommit(
        c.env,
        c.req.raw,
        access,
        access.cipher,
        moved.revision,
        moved.command,
        moved.sealedKey
      )
    return response
  })
)

machineSessionRoutes.get(`${sessionPath}/transcript`, (c) =>
  respond(c, (access) =>
    c.env.DB.transaction(async (tx) =>
      sessionTranscript(
        tx,
        await loadSession(tx, access, "share"),
        c.req.query("before"),
        c.req.query("limit")
      )
    )
  )
)

machineSessionRoutes.get(`${sessionPath}/transcript/:itemId/details`, (c) =>
  respond(c, (access) =>
    c.env.DB.transaction(async (tx) =>
      sessionDetails(
        tx,
        await loadSession(tx, access, "share"),
        c.req.param("itemId"),
        c.req.query("after")
      )
    )
  )
)

machineSessionRoutes.get(`${sessionPath}/transcript/:itemId/body`, (c) =>
  respond(c, (access) =>
    c.env.DB.transaction(async (tx) =>
      sessionBody(tx, await loadSession(tx, access, "share"), c.req.param("itemId"), c.req.query())
    )
  )
)

machineSessionRoutes.get(`${sessionPath}/events`, (c) =>
  respond(c, (access) =>
    c.env.DB.transaction(async (tx) =>
      sessionEvents(tx, await loadSession(tx, access, "share"), Number(c.req.query("since") ?? 0))
    )
  )
)

machineSessionRoutes.post(`${sessionPath}/update`, (c) =>
  respond(c, async (access) => {
    const update = await bodyOf(c, UpdateSessionRequest)
    return changeMachineSession(c.env, c.req.raw, access, { kind: "update", update })
  })
)

machineSessionRoutes.post(`${sessionPath}/config`, (c) =>
  respond(c, async (access) => {
    const { configId, value } = await bodyOf(c, SetConfigRequest)
    if (!["model", "effort", "speed"].includes(configId) || !value.trim() || value.length > 512)
      throw new SandboxFailure(400, "Invalid harness setting")
    return c.env.DB.transaction(async (tx) => {
      const { values, runnerStart, session } = await loadSession(tx, access, "update")
      assertOpenAgent(session)
      if (
        runnerStart.harnessId !== "codex" &&
        !(runnerStart.harnessId === "claude-code" && values.session?.createdByAgentId)
      )
        throw new SandboxFailure(422, "This chat does not support runner settings")
      const configSelections = { ...runnerStart.configSelections, [configId]: value }
      const updated = { ...values, runnerStart: { ...runnerStart, configSelections } }
      await saveSessionValues(tx, access, updated)
      return { configId, configSelections }
    })
  })
)

machineSessionRoutes.post(`${sessionPath}/read`, (c) =>
  respond(c, async (access) => {
    const { throughSequence } = await bodyOf(c, MarkSessionReadRequest)
    return changeMachineSession(c.env, c.req.raw, access, { kind: "read", throughSequence })
  })
)

machineSessionRoutes.post(`${sessionPath}/unread`, (c) =>
  respond(c, (access) => changeMachineSession(c.env, c.req.raw, access, { kind: "unread" }))
)

machineSessionRoutes.post(`${sessionPath}/clear-plan-approval`, (c) =>
  respond(c, (access) =>
    changeMachineSession(c.env, c.req.raw, access, { kind: "clear-plan-approval" })
  )
)

const previousDelivery = async (
  tx: CloudQueries,
  chatId: string,
  promptId: string
): Promise<"queued" | "sent" | undefined> => {
  const prompt = cloudChatPrompt
  const [pending] = await tx
    .select({ state: prompt.state })
    .from(prompt)
    .where(and(eq(prompt.chatId, chatId), eq(prompt.promptId, promptId)))
  if (pending) return pending.state === "sent" ? "sent" : "queued"
  const item = cloudChatItem
  const [sent] = await tx
    .select({ id: item.itemId })
    .from(item)
    .where(and(eq(item.chatId, chatId), eq(item.role, "user"), eq(item.messageId, promptId)))
    .limit(1)
  return sent ? "sent" : undefined
}

machineSessionRoutes.post(`${sessionPath}/prompt`, (c) =>
  respond(c, async (access): Promise<PromptAcceptedResponse> => {
    const body = await bodyOf(c, PromptRequest)
    const promptId = body.messageId ?? body.clientActionId ?? crypto.randomUUID()
    if (
      !promptId ||
      promptId.length > 200 ||
      (!body.text.trim() && !body.attachments?.length) ||
      body.text.length > 1_000_000
    ) {
      throw new SandboxFailure(400, "Invalid prompt")
    }
    const refs = promptAttachments.safeParse(body.attachments ?? [])
    if (!refs.success) throw new SandboxFailure(400, "Invalid attachments")
    const { chatId, cipher } = access
    const result = await c.env.DB.transaction(async (tx) => {
      const { chat, session } = await loadSession(tx, access, "update")
      assertOpenAgent(session)
      const previous = await previousDelivery(tx, chatId, promptId)
      if (previous) return { delivered: previous }
      const sent = await Effect.runPromise(
        sendChatPrompt(
          tx,
          cipher,
          chat,
          promptId,
          {
            text: body.text,
            ...(c.req.query("event") === "1" && { origin: "system" as const }),
            ...sentByAgentFields(sentByAgentOf(body)),
            ...(refs.data.length ? { attachments: refs.data } : {})
          },
          body.delivery === "steer" ? c.req.query("steerTurn") : undefined
        )
      )
      const delivered: "sent" | "queued" = sent.command?.promptId === promptId ? "sent" : "queued"
      return { delivered, sent, steer: sent.steer }
    })
    if (result.sent)
      await afterCommit(c.env, c.req.raw, access, cipher, result.sent.revision, result.sent.command)
    return {
      accepted: true,
      sessionId: chatId,
      delivered: result.delivered,
      ...(result.delivered === "queued" ? { queueItemId: promptId } : {}),
      ...(result.steer ? { steer: result.steer } : {}),
      ...(body.delivery === "steer" && result.delivered === "queued" && !result.steer
        ? { steerDeclined: true }
        : {})
    }
  })
)

const control = (c: SessionContext, command: RunnerChatCommand) =>
  respond(c, async (access, key) => {
    const { chat, session } = await c.env.DB.transaction((tx) => loadSession(tx, access, "share"))
    assertOpenAgent(session)
    await sendCommand(c.env, c.req.raw, chat, key, command)
    return { queued: true }
  })

machineSessionRoutes.post(`${sessionPath}/cancel`, (c) =>
  control(c, { type: "cancel", commandId: crypto.randomUUID() })
)

machineSessionRoutes.post(`${sessionPath}/questions/:id/answer`, async (c) => {
  const answer = Schema.decodeUnknownOption(SetQuestionAnswerRequest)(
    await c.req.json().catch(() => undefined)
  )
  if (answer._tag === "None") return c.json({ error: "Invalid answer" }, 400)
  const { clientActionId, outcome, answers } = answer.value
  return control(c, {
    type: "answer",
    commandId: clientActionId ?? crypto.randomUUID(),
    questionId: c.req.param("id"),
    outcome,
    ...(answers ? { answers } : {})
  })
})
