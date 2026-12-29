import type { PluginEventSubscription } from "@codevisor/api"
import { z } from "zod"

import {
  clockEventTypes,
  clockPlugin
} from "../../../../server/src/plugins/events/clock-event-types.js"
import { describeCron } from "../../../../server/src/plugins/events/clock-schedule-text.js"
import {
  cronSchedule,
  isTimeZone,
  parseCron,
  parseLocalTime
} from "../../../../server/src/plugins/events/clock-schedules.js"
import { SandboxFailure } from "../../sandboxes/errors.js"
import type { Watch } from "./event-state.js"
import type { EventBatch } from "./plugin-sources.js"

export { clockEventTypes, clockPlugin }

export const isClock = (plugin: string) =>
  plugin.toLowerCase() === "clock" || plugin === clockPlugin

export const prepareClock = (event: string, args: Record<string, unknown>, now: number) => {
  const zone = args.timezone ?? "UTC"
  if (typeof zone !== "string" || !isTimeZone(zone)) throw invalid("Invalid IANA time zone")
  if (event === "every") return recurring(args.cron, zone, now)

  let time: number | undefined
  if (event === "after") time = now + delay(args)
  else if (event === "at" && typeof args.at === "string") time = parseLocalTime(args.at, zone)
  if (time === undefined || !(time > now) || !Number.isFinite(new Date(time).getTime()))
    throw invalid("Choose a time in the future")

  const firesAt = new Date(time).toISOString()
  const label = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    dateStyle: "medium",
    timeStyle: "short"
  }).format(time)
  return {
    arguments: { ...args, timezone: zone, dueAt: firesAt },
    explained: `Once at ${label} (${zone})`,
    label,
    firesAt,
    nextAt: time
  }
}

export const clockRun = ({ subscription, cursor, nextAt }: Watch, now: number) => {
  if (subscription.event !== "every") return occurrence(subscription, nextAt, now, 0)

  const args = subscription.arguments
  const cron = requireCron(args.cron, String(args.timezone))
  const schedule = cronSchedule(cron, Date.parse(String(args.since)))
  const due = schedule.due(cursor ? Date.parse(cursor) : undefined, now)
  if (!due) return undefined
  return {
    ...occurrence(subscription, due.scheduledFor, now, due.missedRuns),
    nextAt: schedule.nextAfter(now)
  }
}

const occurrence = (
  subscription: PluginEventSubscription,
  due: number,
  now: number,
  missedRuns: number
): EventBatch => {
  const scheduledFor = new Date(due).toISOString()
  return {
    cursor: scheduledFor,
    nextAt: undefined,
    events: [
      {
        name: subscription.event,
        eventId: subscription.id + ":" + scheduledFor,
        timestamp: scheduledFor,
        data: { scheduledFor, firedAt: new Date(now).toISOString(), missedRuns }
      }
    ]
  }
}

const amount = z.number().nonnegative().default(0)
const duration = z.object({ seconds: amount, minutes: amount, hours: amount, days: amount })

const delay = (args: Record<string, unknown>) => {
  const parsed = duration.safeParse(args)
  if (!parsed.success) throw invalid("Expected nonnegative seconds, minutes, hours or days")
  const { seconds, minutes, hours, days } = parsed.data
  return Math.round(1000 * (seconds + 60 * (minutes + 60 * (hours + 24 * days))))
}

const requireCron = (value: unknown, zone: string) => {
  if (typeof value !== "string") throw invalid("Missing cron expression")
  const cron = parseCron(value, zone)
  if (typeof cron === "string") throw invalid(cron)
  return cron
}

const recurring = (value: unknown, timezone: string, now: number) => {
  const cron = requireCron(value, timezone)
  const label = describeCron(cron) ?? `On the cron schedule "${String(value)}"`
  const nextAt = nextOccurrence(cron, now)
  if (!nextAt) throw invalid("Choose a schedule with a future occurrence")
  return {
    arguments: { cron: value, timezone, since: new Date(now).toISOString() },
    explained: `${label} (${timezone})`,
    label,
    firesAt: undefined,
    nextAt
  }
}

const nextOccurrence = (cron: Parameters<typeof cronSchedule>[0], now: number) => {
  try {
    return cronSchedule(cron, now).nextAfter(now)
  } catch {
    return undefined
  }
}

const invalid = (message: string) => new SandboxFailure(400, "Clock: " + message)
