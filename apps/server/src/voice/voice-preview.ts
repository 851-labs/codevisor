import type { LiveConnection, LiveSessionConfig } from "./live-api.js"
import { withoutSilence } from "./voice-audio.js"
import { LIVE_MODEL, voiceCatalog } from "./voice-catalog.js"
import { openVoiceLine } from "./voice-line.js"

export const QUIET_AFTER_PREVIEW_MS = 1_500
export const LONGEST_PREVIEW_MS = 15_000
export const SILENCE_CHUNK_MS = 100
export const PREVIEW_SAMPLE_RATE = 24_000

const BYTES_PER_SAMPLE = 2
const SILENCE = Buffer.alloc(
  (PREVIEW_SAMPLE_RATE * BYTES_PER_SAMPLE * SILENCE_CHUNK_MS) / 1_000
).toString("base64")

export const previewSession = (voice: string): LiveSessionConfig => ({
  model: LIVE_MODEL,
  instructions:
    "You are demonstrating how a voice sounds. Say the one line you are given, warmly and naturally, then stay silent. Never say anything else.",
  input: [
    {
      type: "message",
      role: "developer",
      content: [
        {
          type: "input_text",
          text: `Begin immediately. Read the following exactly, without an introduction or explanation: <say>${previewLine(voice)}</say>`
        }
      ]
    }
  ],
  audio: { output: { voice } }
})

export const recordVoicePreview = (connection: LiveConnection): Promise<Buffer> =>
  new Promise((resolve) => {
    const heard: Array<Buffer> = []
    let quiet: NodeJS.Timeout | undefined

    const recorded = (): void => resolve(withoutSilence(Buffer.concat(heard), PREVIEW_SAMPLE_RATE))
    const line = openVoiceLine(connection, () => {
      clearTimeout(quiet)
      clearTimeout(limit)
      clearInterval(listening)
      recorded()
    })
    const finish = (): void => {
      recorded()
      line.hangUp()
    }
    const limit = setTimeout(finish, LONGEST_PREVIEW_MS)
    const listening = setInterval(
      () => connection.send({ type: "session.input_audio.append", audio: SILENCE }),
      SILENCE_CHUNK_MS
    )

    connection.onEvent((event) => {
      if (event["type"] === "session.output_audio.delta") heard.push(audioOf(event))
      if (event["type"] !== "session.output_transcript.delta") return

      clearTimeout(quiet)
      quiet = setTimeout(finish, QUIET_AFTER_PREVIEW_MS)
    })
  })

const audioOf = (event: Readonly<Record<string, unknown>>): Buffer => {
  const delta = event["delta"]
  return typeof delta === "string" ? Buffer.from(delta, "base64") : Buffer.alloc(0)
}

const previewLine = (voice: string): string => {
  const title = voiceCatalog.find((option) => option.id === voice)?.title ?? "your bot"
  return `Hi, I'm ${title}. This is how I'll sound when we talk.`
}
