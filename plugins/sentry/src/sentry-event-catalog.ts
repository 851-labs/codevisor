import { emptyArguments, type EventType } from "@codevisor/plugin-kit"

export const sentryEvents = {
  issueCreated: "issue.created",
  issueRegressed: "issue.regressed",
  issueEscalating: "issue.escalating",
  issueAssigned: "issue.assigned"
} as const

export const text = { type: "string" }
export const flag = { type: "boolean" }
export const time = { type: "string", format: "date-time" }
const count = { type: "integer" }

export const record = (properties: Record<string, unknown>) => ({
  type: "object",
  properties,
  required: Object.keys(properties)
})

export const nullable = (schema: { type: string } & Record<string, unknown>) => ({
  ...schema,
  type: [schema.type, "null"]
})

const organization = record({ id: text, slug: text, name: text })
const assignee = record({ type: { type: "string", enum: ["user", "team"] }, id: text, name: text })

export const issue = record({
  id: text,
  shortId: text,
  title: text,
  culprit: text,
  level: text,
  status: text,
  substatus: nullable(text),
  url: text,
  project: record({ id: text, slug: text, name: text }),
  firstSeen: time,
  lastSeen: time,
  count,
  userCount: count,
  assignee: nullable(assignee)
})

export const sentryEvent = (
  name: string,
  title: string,
  description: string,
  payload: Record<string, unknown>
): EventType => ({
  name,
  title,
  description,
  delivery: ["push"],
  inputSchema: emptyArguments,
  payloadSchema: record({ organization, ...payload })
})

export const sentryIssueEventTypes: ReadonlyArray<EventType> = [
  sentryEvent(
    sentryEvents.issueCreated,
    "New issue",
    "Sentry saw a new issue in an organization you belong to. Filter on organization.slug, issue.project.slug or issue.level.",
    { issue }
  ),
  sentryEvent(
    sentryEvents.issueRegressed,
    "Regression",
    "A resolved issue came back. release is the release it regressed in, or null.",
    { issue, release: nullable(text) }
  ),
  sentryEvent(
    sentryEvents.issueEscalating,
    "Escalating",
    "An issue is escalating: it's getting many more events than usual.",
    { issue }
  ),
  sentryEvent(
    sentryEvents.issueAssigned,
    "Assigned to me or my team",
    "An issue was assigned to you (toMe) or to one of your teams (toMyTeam). byMe is true when you assigned it.",
    { issue, assignee, toMe: flag, toMyTeam: flag, byMe: flag }
  )
]
