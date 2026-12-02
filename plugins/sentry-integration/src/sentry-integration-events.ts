import type { EventType } from "@codevisor/plugin-kit"
import {
  flag,
  issue,
  nullable,
  record,
  sentryEvent,
  sentryIssueEventTypes,
  text,
  time
} from "@codevisor/plugin-sentry/sentry-event-catalog"

export const integrationEvents = {
  commentCreated: "comment.created",
  alertFired: "alert.fired"
} as const

export const sentryIngress = { name: "sentry", title: "Sentry webhooks", route: "sentry" }

const person = record({ id: text, name: text, email: text })

const needsIntegration =
  "Arrives only from Sentry organizations that installed the Codevisor integration."

export const sentryIntegrationEventTypes: ReadonlyArray<EventType> = [
  ...sentryIssueEventTypes,
  sentryEvent(
    integrationEvents.commentCreated,
    "New comment",
    `Someone commented on an issue. byMe is true for your own comments. ${needsIntegration}`,
    {
      issue,
      comment: record({ id: text, text, createdAt: time }),
      author: nullable(person),
      byMe: flag
    }
  ),
  sentryEvent(
    integrationEvents.alertFired,
    "Alert fired",
    `An alert that uses "Send a notification via Codevisor" fired. alert.kind is "issue" or "metric"; issue is null for metric alerts. ${needsIntegration}`,
    {
      alert: record({
        kind: { type: "string", enum: ["issue", "metric"] },
        rule: text,
        status: text
      }),
      issue: nullable(issue)
    }
  )
]
