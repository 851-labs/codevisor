import type { EventOccurrence } from "@codevisor/plugin-kit"
import type { SentryActivity, SentryIssue, SentryPerson } from "@codevisor/plugin-sentry/sentry-api"
import {
  activityOccurrence,
  type OrganizationView
} from "@codevisor/plugin-sentry/sentry-occurrences"
import { issuePayload, occurrence } from "@codevisor/plugin-sentry/sentry-payloads"

import { integrationEvents } from "./sentry-integration-events.js"

export interface SentryAlert {
  kind: "issue" | "metric"
  rule: string
  status: string
  key: string
  timestamp: string
}

export const maxCommentChars = 4_000

export const commentOccurrences = (
  view: OrganizationView,
  issue: SentryIssue,
  commentId: string
): Array<EventOccurrence> =>
  issue.activity
    .filter((activity) => activity.type === "note" && activity.id === commentId)
    .map((note) =>
      activityOccurrence(integrationEvents.commentCreated, view, issue, note, {
        comment: commentPayload(note),
        author: personPayload(note.user),
        byMe: note.user?.id === view.me.id
      })
    )

export const alertOccurrences = (
  view: OrganizationView,
  alert: SentryAlert,
  issue: SentryIssue | undefined
): Array<EventOccurrence> => [
  occurrence(
    integrationEvents.alertFired,
    `${alert.kind}:${alert.key}`,
    alert.timestamp,
    view.organization,
    {
      alert: { kind: alert.kind, rule: alert.rule, status: alert.status },
      issue: issue === undefined ? null : issuePayload(issue)
    }
  )
]

const personPayload = (person: SentryPerson | null | undefined) =>
  person === null || person === undefined
    ? null
    : { id: person.id, name: person.name, email: person.email }

const commentPayload = (note: SentryActivity) => ({
  id: note.id,
  text: clipped(typeof note.data.text === "string" ? note.data.text : ""),
  createdAt: note.dateCreated
})

const clipped = (text: string): string =>
  text.length > maxCommentChars ? `${text.slice(0, maxCommentChars)}…` : text
