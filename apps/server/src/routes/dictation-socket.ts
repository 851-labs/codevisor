import { DICTATION_FEATURE_FLAG } from "@codevisor/api"
import type { WebSocket } from "ws"

import { enabledFeatureFlags } from "../infra/feature-flags.js"
import { rawDataBytes } from "../infra/ws-raw-data.js"
import { HttpFailure } from "../server-context.js"
import { stringField } from "../unknown-values.js"
import {
  openDictationRelay,
  type DictationRelay,
  type DictationReply
} from "../voice/dictation-relay.js"
import type { VoiceService } from "../voice/voice-service.js"
import type { SettingsReader } from "../voice/voice-settings.js"

export const DICTATION_SOCKET_PATH = "/v1/voice/dictation/socket"

export const DICTATION_IS_OFF = "Dictation is off. Turn it on in Settings, under Developer"

type DictationState =
  | { readonly kind: "waiting"; readonly heard: ReadonlyArray<Buffer> }
  | { readonly kind: "finished-early"; readonly heard: ReadonlyArray<Buffer> }
  | { readonly kind: "open"; readonly relay: DictationRelay }
  | { readonly kind: "closed" }

export const attachDictationSocket = (
  db: SettingsReader,
  voice: Pick<VoiceService, "transcribe">,
  socket: WebSocket
): void => {
  let state: DictationState = { kind: "waiting", heard: [] }
  const current = (): DictationState => state

  const reply = (message: DictationReply): void => {
    if (socket.readyState !== socket.OPEN) return

    socket.send(JSON.stringify(message))
    if (message.type !== "words") socket.close()
  }

  const open = async (): Promise<void> => {
    const flags = await enabledFeatureFlags(db)
    if (!flags.has(DICTATION_FEATURE_FLAG)) throw new HttpFailure(404, DICTATION_IS_OFF)
    const connection = await voice.transcribe(db)

    const waited = current()
    if (waited.kind !== "waiting" && waited.kind !== "finished-early") return connection.close()

    const relay = openDictationRelay(connection, reply)
    state = { kind: "open", relay }
    for (const pcm of waited.heard) relay.hear(pcm)
    if (waited.kind === "finished-early") relay.finish()
  }

  const hear = (pcm: Buffer): void => {
    if (state.kind === "waiting") state = { kind: "waiting", heard: [...state.heard, pcm] }
    if (state.kind === "open") state.relay.hear(pcm)
  }

  const finish = (): void => {
    if (state.kind === "waiting") state = { kind: "finished-early", heard: state.heard }
    if (state.kind === "open") state.relay.finish()
  }

  socket.on("message", (data, isBinary) => {
    if (isBinary) return hear(rawDataBytes(data))
    if (isFinish(rawDataBytes(data))) finish()
  })
  socket.on("close", () => {
    if (state.kind === "open") state.relay.cancel()
    state = { kind: "closed" }
  })
  void open().catch((error: unknown) => reply(failure(error)))
}

const isFinish = (text: Buffer): boolean => {
  try {
    return stringField(JSON.parse(text.toString("utf8")), "type") === "finish"
  } catch {
    return false
  }
}

const failure = (error: unknown): DictationReply => {
  const message = error instanceof Error ? error.message : "Dictation couldn't start"
  const needsKey = error instanceof HttpFailure && error.status === 409
  return { type: "failed", reason: needsKey ? "no-key" : "refused", message }
}
