import { retentionPause, startArchiveRetention } from "./archive-retention.js"
import { finishInterruptedErasures } from "./interrupted-erasures.js"
import { removeBot } from "./routes/bot-remove.js"
import { deleteServerSession } from "./routes/sessions.js"
import type {
  CodevisorServerConfig,
  CodevisorServerServices,
  EventFanout,
  RouteState
} from "./server-context-types.js"
import { forgetUnrestorableSnapshots } from "./unrestorable-snapshots.js"

export const startServerArchiveRetention = (
  services: CodevisorServerServices,
  config: CodevisorServerConfig,
  fanout: EventFanout,
  routeState: RouteState
): (() => void) => {
  const isBusy = (): boolean =>
    routeState.activeTurnSessions.size > 0 || routeState.activePromptSessions.size > 0
  const pause = retentionPause(isBusy)

  return startArchiveRetention({
    db: services.db,
    isBusy,
    attachments: services.attachments,
    deleteChat: (chat) => deleteServerSession(services, fanout, chat.id, pause),
    removeBot: (bot) => removeBot(services, config, fanout, routeState, bot, pause),
    finishErasures: () =>
      finishInterruptedErasures({ services, config, fanout, routeState, pause }),
    forgetUnrestorableSnapshots: () => forgetUnrestorableSnapshots(services, config.id)
  })
}
