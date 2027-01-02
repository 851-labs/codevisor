import { field, stringField } from "../unknown-values.js"
import { makeDictationTranscript, type DictatedWords } from "./dictated-words.js"
import type { LiveConnection, LiveEvent } from "./live-api.js"
import { DICTATION_SAMPLE_RATE, makeSpeechTurns } from "./speech-turns.js"
import { DICTATION_MODEL } from "./voice-catalog.js"

export const LONGEST_WAIT_FOR_WORDS_MS = 5_000

export type DictationReply =
  | ({ readonly type: "words" } & DictatedWords)
  | { readonly type: "done" }
  | {
      readonly type: "failed"
      readonly reason: "lost" | "no-key" | "refused"
      readonly message: string
    }

export interface DictationRelay {
  readonly hear: (pcm: Buffer) => void
  readonly finish: () => void
  readonly cancel: () => void
}

type RelayState = "starting" | "finishing-early" | "listening" | "finishing" | "ended"

const ITEM = "conversation.item.input_audio_transcription"

export const openDictationRelay = (
  connection: LiveConnection,
  reply: (reply: DictationReply) => void
): DictationRelay => {
  const transcript = makeDictationTranscript()
  const turns = makeSpeechTurns()
  const early: Array<Buffer> = []
  let state: RelayState = "starting"
  let committed = 0
  let patience: NodeJS.Timeout | undefined

  const end = (last?: DictationReply): void => {
    if (state === "ended") return

    state = "ended"
    clearTimeout(patience)
    if (last !== undefined) reply(last)
    connection.close()
  }

  const commit = (): void => {
    turns.close()
    committed += 1
    connection.send({ type: "input_audio_buffer.commit" })
  }

  const send = (pcm: Buffer): void => {
    connection.send({ type: "input_audio_buffer.append", audio: pcm.toString("base64") })
    if (turns.heard(pcm) === "paused") commit()
  }

  const endWhenSettled = (): void => {
    if (state === "finishing" && transcript.settledItems() >= committed) end({ type: "done" })
  }

  const finishListening = (): void => {
    state = "finishing"
    if (turns.isOpen() || transcript.words().unsure.length > 0) commit()
    endWhenSettled()
  }

  const begin = (): void => {
    if (state !== "starting" && state !== "finishing-early") return

    const isFinished = state === "finishing-early"
    state = "listening"
    for (const pcm of early.splice(0)) send(pcm)
    if (isFinished) finishListening()
  }

  const tellWords = (): void => reply({ type: "words", ...transcript.words() })

  connection.onEvent((event) => {
    if (state === "ended") return
    const itemId = stringField(event, "item_id") ?? ""
    switch (event["type"]) {
      case "session.updated":
        return begin()
      case `${ITEM}.delta`:
        transcript.heard(itemId, stringField(event, "delta") ?? "")
        return tellWords()
      case `${ITEM}.completed`:
        transcript.settle(itemId, stringField(event, "transcript"))
        tellWords()
        return endWhenSettled()
      case `${ITEM}.failed`:
        transcript.settle(itemId)
        tellWords()
        return endWhenSettled()
      case "error":
        return end({ type: "failed", reason: "refused", message: refusalIn(event) })
    }
  })
  connection.onClose(() =>
    end({ type: "failed", reason: "lost", message: "OpenAI closed the connection" })
  )
  connection.send({ type: "session.update", session: dictationSession })

  return {
    hear: (pcm) => {
      if (state === "starting") early.push(pcm)
      if (state === "listening") send(pcm)
    },
    finish: () => {
      if (state !== "starting" && state !== "listening") return

      patience = setTimeout(() => end({ type: "done" }), LONGEST_WAIT_FOR_WORDS_MS)
      if (state === "starting") state = "finishing-early"
      else finishListening()
    },
    cancel: () => end()
  }
}

const dictationSession = {
  type: "transcription",
  audio: {
    input: {
      format: { type: "audio/pcm", rate: DICTATION_SAMPLE_RATE },
      transcription: { model: DICTATION_MODEL, delay: "minimal" },
      turn_detection: null
    }
  }
}

const refusalIn = (event: LiveEvent): string =>
  `OpenAI couldn't write this down: ${stringField(field(event, "error"), "message") ?? "no reason given"}`
