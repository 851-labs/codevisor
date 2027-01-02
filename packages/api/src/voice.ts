import { Schema } from "effect"

export const VOICE_FEATURE_FLAG = "voice"

export const DICTATION_FEATURE_FLAG = "dictation"

export const VoiceOption = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  detail: Schema.String
})
export type VoiceOption = typeof VoiceOption.Type

export const VoiceSettings = Schema.Struct({
  hasApiKey: Schema.Boolean,
  voice: Schema.String,
  voices: Schema.Array(VoiceOption)
})
export type VoiceSettings = typeof VoiceSettings.Type

export const UpdateVoiceSettingsRequest = Schema.Struct({
  apiKey: Schema.optional(Schema.String),
  voice: Schema.optional(Schema.String)
})
export type UpdateVoiceSettingsRequest = typeof UpdateVoiceSettingsRequest.Type

export const StartVoiceCallRequest = Schema.Struct({
  sessionId: Schema.String,
  sdp: Schema.String
})
export type StartVoiceCallRequest = typeof StartVoiceCallRequest.Type

export const VoiceCall = Schema.Struct({
  id: Schema.String,
  sessionId: Schema.String,
  sdp: Schema.String
})
export type VoiceCall = typeof VoiceCall.Type

export const VOICE_SETTINGS_NAMESPACE = "voice"

export const StartVoicePreviewRequest = Schema.Struct({
  voice: Schema.String
})
export type StartVoicePreviewRequest = typeof StartVoicePreviewRequest.Type

export const VoicePreview = Schema.Struct({
  voice: Schema.String,
  audio: Schema.String
})
export type VoicePreview = typeof VoicePreview.Type
