import type { SkillDefinition } from "@codevisor/plugin-kit"
import { issueEventGuide, sentrySkillWith } from "@codevisor/plugin-sentry/sentry-skill"

export const sentryIntegrationSkill: SkillDefinition = sentrySkillWith([
  "Subscribe to Sentry events to wake on problems as they happen. Organizations that installed the Codevisor integration in Sentry deliver every event within seconds; for the others, Codevisor checks Sentry for the issue events about every 30 seconds.",
  "",
  ...issueEventGuide,
  "- `comment.created`: someone commented on an issue (needs the integration).",
  '- `alert.fired`: an alert that uses "Send a notification via Codevisor" fired (needs the integration). `alert.kind` is `"issue"` or `"metric"`; `issue` is null for metric alerts.',
  "",
  "Every payload has the `organization` and, except metric alerts, the `issue` with its `shortId`, `title`, `culprit`, `level`, `project`, `url`, counts and `assignee`."
])
