import { cancelDeferredArchivesFor } from "../deferred-archives.js"
import { postBotMessage } from "../routes/bot-turns.js"
import {
  defaultPromptDelivery,
  deliverQueuedPrompt,
  refuseWhileUpdating
} from "../routes/prompt-delivery.js"
import { drainPromptQueue } from "../routes/prompt-queue.js"
import type { RouteContext } from "../routes/route-context.js"
import { run, swallowError } from "../server-context.js"

export type VoiceCallHost = Pick<RouteContext, "services" | "fanout" | "routeState" | "config">

export const sayToBot = async (
  { services, fanout, routeState, config }: VoiceCallHost,
  sessionId: string,
  text: string
): Promise<void> => {
  await refuseWhileUpdating(services, routeState, sessionId)
  const queued = await run(
    services.db.createPromptQueueItem(
      sessionId,
      spokenMessageEvent(text),
      [],
      undefined,
      undefined,
      "system"
    )
  )
  await cancelDeferredArchivesFor(services, sessionId)
  await postBotMessage(services, fanout, sessionId, { id: queued.id, sender: "user", text })

  await deliverQueuedPrompt(
    services,
    fanout,
    routeState,
    config.id,
    sessionId,
    queued.id,
    defaultPromptDelivery
  )
  void drainPromptQueue(services, fanout, routeState, config.id, sessionId).catch(swallowError)
}

const spokenMessageEvent = (text: string): string =>
  [
    '<codevisor-event type="voice.message">',
    "The user said this to you out loud on a voice call. It is a transcript of their speech, so expect small mistakes and filler. Reply with `messages.send` as usual; your reply is read out to them, so write short plain sentences with no code, links, lists or markdown.",
    "",
    text,
    "</codevisor-event>"
  ].join("\n")
