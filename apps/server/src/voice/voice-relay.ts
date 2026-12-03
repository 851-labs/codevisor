import { randomUUID } from "node:crypto"

import { failureMessage } from "../server-context.js"
import { field, stringField } from "../unknown-values.js"
import type { LiveConnection, LiveEvent } from "./live-api.js"
import { openVoiceLine, type VoiceLine } from "./voice-line.js"
import { MESSAGE_BOT_TOOL } from "./voice-session.js"

export interface VoiceRelayHost {
  readonly messageBot: (text: string) => Promise<void>
  readonly ended: () => void
}

export interface VoiceRelay extends VoiceLine {
  readonly botSaid: (text: string) => void
}

export const SPOKEN_CHUNK_CHARACTERS = 1_200

export const makeVoiceRelay = (connection: LiveConnection, host: VoiceRelayHost): VoiceRelay => {
  const say = (text: string): void => {
    for (const content of spokenChunks(text)) {
      connection.send({
        type: "session.commentary.append",
        event_id: randomUUID(),
        delegation_id: null,
        content
      })
    }
  }

  const answer = (callId: string, output: ToolOutput): void => {
    connection.send({
      type: "response.item.create",
      event_id: randomUUID(),
      item: { type: "function_call_output", call_id: callId, output: JSON.stringify(output) }
    })
    connection.send({ type: "response.create", event_id: randomUUID() })
  }

  const run = (call: ToolCall): void => {
    const text = messageIn(call)
    if (text === undefined) return answer(call.id, notUnderstood(call))

    host.messageBot(text).then(
      () => answer(call.id, { sent: true }),
      (cause: unknown) => answer(call.id, { sent: false, error: failureMessage(cause) })
    )
  }

  const line = openVoiceLine(connection, host.ended)

  connection.onEvent((event) => {
    const call = finishedToolCall(event)
    if (call !== undefined) run(call)
  })

  return { botSaid: say, hangUp: line.hangUp }
}

interface ToolCall {
  readonly id: string
  readonly name: string | undefined
  readonly arguments: string | undefined
}

interface ToolOutput {
  readonly sent: boolean
  readonly error?: string
}

const finishedToolCall = (event: LiveEvent): ToolCall | undefined => {
  if (event["type"] !== "response.event") return undefined

  const update = field(event, "event")
  const item = field(update, "item")
  const id = stringField(item, "call_id")
  const isFinishedCall =
    stringField(update, "type") === "response.output_item.done" &&
    stringField(item, "type") === "function_call"
  if (!isFinishedCall || id === undefined) return undefined
  return { id, name: stringField(item, "name"), arguments: stringField(item, "arguments") }
}

const messageIn = (call: ToolCall): string | undefined => {
  if (call.name !== MESSAGE_BOT_TOOL) return undefined

  const text = stringField(parsed(call.arguments ?? ""), "text")?.trim()
  return text === undefined || text.length === 0 ? undefined : text
}

const notUnderstood = (call: ToolCall): ToolOutput => ({
  sent: false,
  error:
    call.name === MESSAGE_BOT_TOOL
      ? "The message was empty. Send it again with the text to pass on."
      : `There is no tool called ${call.name ?? "that"}. Use ${MESSAGE_BOT_TOOL}.`
})

const parsed = (json: string): unknown => {
  try {
    return JSON.parse(json)
  } catch {
    return undefined
  }
}

const spokenChunks = (text: string): ReadonlyArray<string> => {
  const chunks: Array<string> = []
  let rest = text.trim()
  while (rest.length > SPOKEN_CHUNK_CHARACTERS) {
    const cut = chunkEnd(rest)
    chunks.push(rest.slice(0, cut).trim())
    rest = rest.slice(cut).trim()
  }
  if (rest.length > 0) chunks.push(rest)
  return chunks
}

const chunkEnd = (text: string): number => {
  const window = text.slice(0, SPOKEN_CHUNK_CHARACTERS)
  const sentence = Math.max(window.lastIndexOf(". "), window.lastIndexOf("\n"))
  if (sentence > 0) return sentence + 1

  const space = window.lastIndexOf(" ")
  return space > 0 ? space : SPOKEN_CHUNK_CHARACTERS
}
