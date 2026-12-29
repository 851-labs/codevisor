import { cronLabel, parseCron } from "@codevisor/plugins/events"

import type { SubscriptionDisplay } from "./builtin-event-sources.js"
import type { EventSource } from "./plugin-event-source-key.js"

export const clockDisplay = (source: EventSource): SubscriptionDisplay => {
  const args = source.arguments
  const timeZone = String(args.timezone)
  if (source.eventName === "every") {
    const expression = String(args.cron)
    return { label: cronLabel(expression, parseCron(expression, timeZone)) }
  }

  const dueAt = String(args.dueAt)
  return { label: oneShotLabel(Date.parse(dueAt), timeZone), firesAt: dueAt }
}

export const oneShotLabel = (time: number, timeZone: string): string =>
  new Intl.DateTimeFormat("en-US", { ...oneShotFormat, timeZone }).format(time)

const oneShotFormat: Intl.DateTimeFormatOptions = {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit"
}
