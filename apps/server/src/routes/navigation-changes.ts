import type { Navigation, NavigationChange, NavigationEvent } from "@codevisor/navigation-store"
import type { Effect } from "effect"

import { appendAndPublish, run } from "../server-context.js"
import type { CodevisorServerServices, EventFanout } from "../server-context.js"

export const applyNavigation = async <A>(
  services: CodevisorServerServices,
  fanout: EventFanout,
  change: (navigation: Navigation) => Effect.Effect<NavigationChange<A>>
): Promise<A> => {
  const { value, events } = await run(services.db.navigate(change))
  await publishEvents({ services, fanout }, events)
  return value
}

export const publishEvents = async (
  {
    services,
    fanout
  }: { readonly services: CodevisorServerServices; readonly fanout: EventFanout },
  events: ReadonlyArray<NavigationEvent>
): Promise<void> => {
  for (const event of events) {
    await appendAndPublish(services.db, fanout, event.kind, event.id, event.payload)
  }
}
