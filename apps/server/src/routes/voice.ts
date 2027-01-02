import {
  DICTATION_FEATURE_FLAG,
  StartVoiceCallRequest,
  StartVoicePreviewRequest,
  UpdateVoiceSettingsRequest,
  VOICE_FEATURE_FLAG,
  VOICE_SETTINGS_NAMESPACE
} from "@codevisor/api"

import { enabledFeatureFlags } from "../infra/feature-flags.js"
import { HttpFailure, matchRoute, readSchema, writeJson } from "../server-context.js"
import type { CodevisorServerServices } from "../server-context.js"
import type { VoiceService } from "../voice/voice-service.js"
import { shownVoiceSettings, updateVoiceSettings } from "../voice/voice-settings.js"
import { isRoute, type RouteContext } from "./route-context.js"
import { publishSyncEntries } from "./sync-reconcilers.js"

export const routeVoice = async (route: RouteContext): Promise<boolean> => {
  const { request, response, url, services } = route
  if (!url.pathname.startsWith("/v1/voice/")) return false

  if (url.pathname === "/v1/voice/settings") return routeSettings(route)

  const voice = await enabledVoice(services)
  if (isRoute(url, request, "/v1/voice/calls", "POST")) {
    const call = await readSchema(request, StartVoiceCallRequest)
    writeJson(response, 201, await voice.start(route, call))
    return true
  }
  if (isRoute(url, request, "/v1/voice/previews", "POST")) {
    const preview = await readSchema(request, StartVoicePreviewRequest)
    writeJson(response, 201, await voice.preview(route, preview))
    return true
  }
  return endCall(route, voice)
}

const routeSettings = async (route: RouteContext): Promise<boolean> => {
  const { request, response, url, services } = route
  const flags = await enabledFeatureFlags(services.db)
  if (!flags.has(VOICE_FEATURE_FLAG) && !flags.has(DICTATION_FEATURE_FLAG)) throw voiceIsOff()

  if (isRoute(url, request, "/v1/voice/settings", "GET")) {
    writeJson(response, 200, await shownVoiceSettings(services.db))
    return true
  }
  if (isRoute(url, request, "/v1/voice/settings", "PUT")) {
    writeJson(response, 200, await changeSettings(route))
    return true
  }
  return false
}

const changeSettings = async ({ request, services, fanout, config }: RouteContext) => {
  const change = await readSchema(request, UpdateVoiceSettingsRequest)
  const { settings, changed } = await updateVoiceSettings(services.db, config.id, change)
  publishSyncEntries(services, fanout, VOICE_SETTINGS_NAMESPACE, changed)
  return settings
}

const endCall = ({ request, response, url }: RouteContext, voice: VoiceService): boolean => {
  const callId = matchRoute(url.pathname, "/v1/voice/calls/:id")
  if (callId === undefined || request.method !== "DELETE") return false

  voice.end(callId)
  response.writeHead(204).end()
  return true
}

const enabledVoice = async (services: CodevisorServerServices): Promise<VoiceService> => {
  const flags = await enabledFeatureFlags(services.db)
  if (services.voice === undefined || !flags.has(VOICE_FEATURE_FLAG)) {
    throw voiceIsOff()
  }
  return services.voice
}

const voiceIsOff = (): HttpFailure =>
  new HttpFailure(404, "Voice is off. Turn it on in Settings, under Developer")
