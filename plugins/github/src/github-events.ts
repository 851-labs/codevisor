import { type EventType } from "@codevisor/plugin-kit"
import { z } from "zod"

import { repository } from "./github-api.js"

export const ingress = { name: "github", route: "github", title: "GitHub App webhooks" }
export const derived =
  "ci_result ci_passed ci_failed ci_completed approved mergeable conflicted stale"
    .split(" ")
    .map((key) => "pull_request." + key)
const topics = [
  ...derived,
  ..."opened updated synchronized merged closed ready_for_review review_requested changes_requested"
    .split(" ")
    .map((key) => "pull_request." + key),
  ..."opened updated closed reopened assigned labeled".split(" ").map((key) => "issue." + key),
  "review.submitted",
  "review_comment.created",
  "review_thread.resolved",
  "comment.created",
  "workflow_run.requested",
  "workflow_run.started",
  "workflow_run.completed",
  "workflow_run.changed",
  "workflow_job.started",
  "workflow_job.completed",
  "workflow_job.changed",
  "check_run.completed",
  "check_run.changed",
  "check_suite.completed",
  "commit_status.changed",
  "push.created",
  "branch.created",
  "branch.deleted",
  "tag.created",
  "release.published",
  "deployment.created",
  "deployment.status_changed",
  "deployment.failed",
  "deployment.succeeded",
  "security_alert.created"
]
const common = z.object({ repo: repository, number: z.number().int().positive().optional() })
const pull = common.extend({
  number: z.number().int().positive(),
  checks: z.enum(["required", "all"]).optional(),
  follow: z.literal("latest").optional(),
  staleHours: z.number().positive().optional()
})
const workflow = z.object({
  repo: repository,
  branch: z.string().optional(),
  workflow: z.string().optional(),
  headSha: z.string().optional(),
  trigger: z.string().optional(),
  runId: z.number().int().optional()
})
export const schema = (name: string) => {
  if (derived.includes(name)) return pull
  if (name.startsWith("workflow_")) return workflow
  if (/^(pull_request|issue|review|review_comment|review_thread|comment)\./.test(name))
    return common
  return common.pick({ repo: true })
}
const text = { type: "string" }
const count = { type: "integer" }
const payloadSchema = {
  type: "object",
  properties: {
    repo: text,
    number: count,
    title: text,
    url: text,
    author: text,
    labels: { type: "array", items: text },
    action: text,
    state: text,
    status: text,
    conclusion: text,
    result: text,
    sha: text,
    headSha: text,
    branch: text,
    base: text,
    workflow: text,
    runId: count,
    jobId: count,
    attempt: count,
    trigger: text,
    ref: text,
    environment: text,
    mergeable: { type: "boolean" },
    complete: { type: "boolean" },
    reviewDecision: text,
    failed: { type: "array", items: { type: "object" } }
  }
}
const descriptions: Record<string, string> = {
  "pull_request.ci_result":
    "Wake on the first failure or final CI result for the current PR revision. Use once for one result.",
  "pull_request.ci_completed":
    "Wake after all selected checks settle, including failed or cancelled runs.",
  "pull_request.ci_failed": "A selected check fails on the current PR revision.",
  "pull_request.ci_passed": "All selected checks pass on the current PR revision.",
  "pull_request.stale": "An open PR has been inactive for staleHours (default 72)."
}
export const eventTypes: EventType[] = topics.map((name) => ({
  name,
  description:
    descriptions[name] ?? "GitHub " + name.replaceAll(/[._]/g, " ") + " in owner/repository.",
  delivery: ["push"],
  inputSchema: { ...z.toJSONSchema(schema(name)), "x-codevisor-prepare": true },
  payloadSchema
}))
