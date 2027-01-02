import type { VoiceOption } from "@codevisor/api"

export const LIVE_MODEL = "gpt-live-1.1"

export const MESSENGER_MODEL = "gpt-6-luna"

export const DICTATION_MODEL = "gpt-live-transcribe"

export const DEFAULT_VOICE = "marin"

export const voiceCatalog: ReadonlyArray<VoiceOption> = [
  { id: DEFAULT_VOICE, title: "Marin", detail: "OpenAI's default voice" },
  { id: "gleam", title: "Gleam", detail: "North American, feminine" },
  { id: "meridian", title: "Meridian", detail: "North American, masculine" },
  { id: "delta", title: "Delta", detail: "Southern U.S., feminine" },
  { id: "cinder", title: "Cinder", detail: "Southern U.S., masculine" },
  { id: "halo", title: "Halo", detail: "British, feminine" },
  { id: "vesper", title: "Vesper", detail: "British, masculine" },
  { id: "willow", title: "Willow", detail: "Irish, feminine" },
  { id: "stone", title: "Stone", detail: "Irish, masculine" },
  { id: "pearl", title: "Pearl", detail: "Australian, feminine" },
  { id: "ripple", title: "Ripple", detail: "Australian, masculine" }
]

export const isKnownVoice = (id: string): boolean => voiceCatalog.some((voice) => voice.id === id)
