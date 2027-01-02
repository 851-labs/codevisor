import { randomUUID } from "node:crypto"

import type {
  Bot,
  StartVoiceCallRequest,
  StartVoicePreviewRequest,
  VoiceCall,
  VoicePreview
} from "@codevisor/api"

import { botForChat } from "../routes/bot-turns.js"
import type { ThreadHost } from "../routes/thread-delivery.js"
import { HttpFailure } from "../server-context.js"
import { openAiLiveApi, type LiveApi, type LiveConnection } from "./live-api.js"
import { wavFile } from "./voice-audio.js"
import { isKnownVoice } from "./voice-catalog.js"
import type { VoiceLine } from "./voice-line.js"
import { PREVIEW_SAMPLE_RATE, previewSession, recordVoicePreview } from "./voice-preview.js"
import { makeVoiceRelay } from "./voice-relay.js"
import { liveSession } from "./voice-session.js"
import { storedVoiceSettings, type SettingsReader } from "./voice-settings.js"
import { voiceThreadWith } from "./voice-thread.js"

export interface VoiceService {
  readonly start: (host: ThreadHost, request: StartVoiceCallRequest) => Promise<VoiceCall>
  readonly preview: (host: ThreadHost, request: StartVoicePreviewRequest) => Promise<VoicePreview>
  readonly end: (callId: string) => boolean
  readonly transcribe: (db: SettingsReader) => Promise<LiveConnection>
}

interface ActiveLine {
  readonly id: string
  readonly key: string
  readonly line: VoiceLine
}

export const MISSING_API_KEY = "Add an OpenAI API key in Settings, under Voice, to call a bot"

export const MISSING_DICTATION_KEY = "Add an OpenAI API key in Settings, under Voice, to dictate"

export const SILENT_PREVIEW = "OpenAI didn't play the voice. Try again."

export const systemVoiceService = (): VoiceService => makeVoiceService(openAiLiveApi)

export const makeVoiceService = (live: LiveApi): VoiceService => {
  const lines = new Map<string, ActiveLine>()
  const previews = new Map<string, Promise<VoicePreview>>()

  const forget = (active: ActiveLine): void => {
    if (lines.get(active.key) === active) lines.delete(active.key)
  }

  const takeOver = (key: string, open: (ended: () => void) => VoiceLine): ActiveLine => {
    lines.get(key)?.line.hangUp()
    const active: ActiveLine = { id: randomUUID(), key, line: open(() => forget(active)) }
    lines.set(key, active)
    return active
  }

  const connect = async (
    host: ThreadHost,
    bot: Bot,
    apiKey: string,
    voice: string,
    sdp: string
  ): Promise<VoiceCall> => {
    const thread = await voiceThreadWith(host, bot)
    const session = liveSession(bot, voice, thread.earlier)
    const answer = await live.createSession({ apiKey, session, sdp })
    const connection = await live.attach(apiKey, answer.sessionId)

    const call = takeOver(chatKey(bot.sessionId), (ended) => {
      const relay = makeVoiceRelay(connection, {
        messageBot: thread.messageBot,
        ended: () => {
          stopListening()
          ended()
        }
      })
      const stopListening = host.fanout.subscribe((event) => {
        const reply = thread.botReply(event)
        if (reply !== undefined) relay.botSaid(reply.text)
      })
      return relay
    })
    return { id: call.id, sessionId: bot.sessionId, sdp: answer.sdp }
  }

  return {
    start: async (host, request) => {
      const bot = await callableBot(host, request.sessionId)
      const { apiKey, voice } = await storedVoiceSettings(host.services.db)
      if (apiKey === undefined) throw new HttpFailure(409, MISSING_API_KEY)

      return connect(host, bot, apiKey, voice, request.sdp)
    },
    preview: async (host, { voice }) => {
      if (!isKnownVoice(voice)) throw new HttpFailure(422, `Unknown voice: ${voice}`)
      const { apiKey } = await storedVoiceSettings(host.services.db)
      if (apiKey === undefined) throw new HttpFailure(409, MISSING_API_KEY)

      const ready = previews.get(voice)
      if (ready !== undefined) return ready

      const recording = recordedPreview(live, apiKey, voice)
      previews.set(voice, recording)
      recording.catch(() => previews.delete(voice))
      return recording
    },
    end: (callId) => {
      const active = [...lines.values()].find((candidate) => candidate.id === callId)
      active?.line.hangUp()
      return active !== undefined
    },
    transcribe: async (db) => {
      const { apiKey } = await storedVoiceSettings(db)
      if (apiKey === undefined) throw new HttpFailure(409, MISSING_DICTATION_KEY)
      return live.transcribe(apiKey)
    }
  }
}

const recordedPreview = async (
  live: LiveApi,
  apiKey: string,
  voice: string
): Promise<VoicePreview> => {
  const spoken = await recordVoicePreview(await live.open(apiKey, previewSession(voice)))
  if (spoken.length === 0) throw new HttpFailure(502, SILENT_PREVIEW)

  return { voice, audio: wavFile(spoken, PREVIEW_SAMPLE_RATE).toString("base64") }
}

const chatKey = (sessionId: string): string => sessionId.toLowerCase()

const callableBot = async ({ services }: ThreadHost, sessionId: string): Promise<Bot> => {
  const bot = await botForChat(services, sessionId)
  if (bot === undefined) throw new HttpFailure(404, "Only a bot's own chat can be called")
  if (bot.isArchived) throw new HttpFailure(409, `${bot.name} is archived`)
  return bot
}
