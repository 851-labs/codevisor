import { randomUUID } from "node:crypto"

import { failureMessage } from "../server-context.js"
import { field, stringField } from "../unknown-values.js"
import type { LiveConnection, LiveEvent } from "./live-api.js"
import { openVoiceLine, type VoiceLine } from "./voice-line.js"

export interface VoiceRelayHost {
  readonly sendToBot: (text: string) => Promise<void>
  readonly ended: () => void
}

export interface VoiceRelay extends VoiceLine {
  readonly botSaid: (text: string) => void
}

export const QUIET_BEFORE_SENDING_MS = 700
export const LONGEST_WAIT_FOR_WORDS_MS = 4_000
export const SPOKEN_CHUNK_CHARACTERS = 1_200

export const NOTHING_HEARD = "I didn't catch that. Ask the user to say it again."

export const makeVoiceRelay = (connection: LiveConnection, host: VoiceRelayHost): VoiceRelay => {
  let heard = ""
  let delegationId: string | undefined
  let quiet: NodeJS.Timeout | undefined
  let deadline: NodeJS.Timeout | undefined

  const say = (text: string): void => {
    for (const content of spokenChunks(text)) {
      connection.send({
        type: "session.commentary.append",
        event_id: randomUUID(),
        delegation_id: delegationId ?? null,
        content
      })
    }
  }

  const passOn = (): void => {
    clearTimeout(quiet)
    clearTimeout(deadline)
    deadline = undefined
    const text = heard.trim()
    heard = ""
    if (text.length === 0) return say(NOTHING_HEARD)

    host.sendToBot(text).catch((cause: unknown) => say(notPassedOn(cause)))
  }

  const waitForQuiet = (): void => {
    clearTimeout(quiet)
    quiet = setTimeout(passOn, QUIET_BEFORE_SENDING_MS)
  }

  const handedOff = (event: LiveEvent): void => {
    const delegation = field(event, "delegation")
    if (stringField(delegation, "target") !== "client") return

    delegationId = stringField(delegation, "id")
    deadline ??= setTimeout(passOn, LONGEST_WAIT_FOR_WORDS_MS)
    waitForQuiet()
  }

  const userSpoke = (event: LiveEvent): void => {
    heard += stringField(event, "delta") ?? ""
    if (deadline !== undefined) waitForQuiet()
  }

  const line = openVoiceLine(connection, () => {
    clearTimeout(quiet)
    clearTimeout(deadline)
    host.ended()
  })

  connection.onEvent((event) => {
    if (event["type"] === "session.input_transcript.delta") userSpoke(event)
    if (event["type"] === "session.delegation.created") handedOff(event)
  })

  return { botSaid: say, hangUp: line.hangUp }
}

const notPassedOn = (cause: unknown): string =>
  `That didn't reach the bot. Tell the user: ${failureMessage(cause)}`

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
