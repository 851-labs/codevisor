import {
  VOICE_SETTINGS_NAMESPACE,
  type UpdateVoiceSettingsRequest,
  type VoiceSettings
} from "@codevisor/api"
import type { CodevisorDatabaseService } from "@codevisor/db"
import type { SyncEntryRecord } from "@codevisor/sync"

import { openSyncStamps, type SyncStamps } from "../infra/sync-ledger.js"
import { HttpFailure, run } from "../server-context.js"
import { DEFAULT_VOICE, isKnownVoice, voiceCatalog } from "./voice-catalog.js"

export interface StoredVoiceSettings {
  readonly apiKey: string | undefined
  readonly voice: string
}

export interface VoiceSettingsChange {
  readonly settings: VoiceSettings
  readonly changed: ReadonlyArray<SyncEntryRecord>
}

export type SettingsReader = Pick<CodevisorDatabaseService, "getSyncEntries">
type SettingsWriter = Pick<CodevisorDatabaseService, "getSyncEntries" | "mergeSyncEntries">

const API_KEY = "apiKey"
const VOICE = "voice"

export const storedVoiceSettings = async (db: SettingsReader): Promise<StoredVoiceSettings> => {
  const entries = await run(db.getSyncEntries(VOICE_SETTINGS_NAMESPACE))
  return { apiKey: storedText(entries, API_KEY), voice: chosenVoice(storedText(entries, VOICE)) }
}

export const shownVoiceSettings = async (db: SettingsReader): Promise<VoiceSettings> => {
  const stored = await storedVoiceSettings(db)
  return { hasApiKey: stored.apiKey !== undefined, voice: stored.voice, voices: voiceCatalog }
}

export const updateVoiceSettings = async (
  db: SettingsWriter,
  serverId: string,
  change: UpdateVoiceSettingsRequest
): Promise<VoiceSettingsChange> => {
  const entries = await run(db.getSyncEntries(VOICE_SETTINGS_NAMESPACE))
  const stamps = openSyncStamps({ serverId }, entries)
  const writes = [...apiKeyWrites(stamps, change.apiKey), ...voiceWrites(stamps, change.voice)]
  const result = await run(db.mergeSyncEntries(VOICE_SETTINGS_NAMESPACE, writes))
  return { settings: await shownVoiceSettings(db), changed: result.changed }
}

const apiKeyWrites = (
  stamps: SyncStamps,
  apiKey: string | undefined
): ReadonlyArray<SyncEntryRecord> => {
  if (apiKey === undefined) return []

  const trimmed = apiKey.trim()
  if (trimmed.length === 0) return [stamps.tombstone(API_KEY)]
  return [stamps.entry(API_KEY, trimmed)]
}

const voiceWrites = (
  stamps: SyncStamps,
  voice: string | undefined
): ReadonlyArray<SyncEntryRecord> => {
  if (voice === undefined) return []
  if (!isKnownVoice(voice)) throw new HttpFailure(422, `Unknown voice: ${voice}`)
  return [stamps.entry(VOICE, voice)]
}

const chosenVoice = (voice: string | undefined): string => {
  if (voice !== undefined && isKnownVoice(voice)) return voice
  return DEFAULT_VOICE
}

const storedText = (entries: ReadonlyArray<SyncEntryRecord>, key: string): string | undefined => {
  const entry = entries.find((candidate) => candidate.key === key)
  if (entry === undefined || entry.deleted === true) return undefined
  if (typeof entry.value !== "string" || entry.value.length === 0) return undefined
  return entry.value
}
