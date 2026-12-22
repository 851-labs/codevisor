import { Hono } from "hono"
import { bodyLimit } from "hono/body-limit"
import { z } from "zod"

import type { RealtimeBindings } from "./env.js"
import { relayPing, signedWithHmac } from "./webhook-relay.js"

const bodyLimitBytes = 25 * 1024 * 1024
const item = z.object({
  id: z.number().int().positive().optional(),
  number: z.number().int().positive().optional()
})
const delivery = z.object({
  repository: z.object({ id: z.number().int().positive() }),
  installation: z.object({ id: z.number().int().positive() }),
  action: z.string().max(80).optional(),
  pull_request: item.extend({ merged: z.boolean().optional() }).optional(),
  issue: item.optional(),
  comment: item.optional(),
  review: item.optional(),
  release: item.optional(),
  state: z.enum(["success", "failure", "error", "pending"]).optional(),
  check_suite: item.optional(),
  check_run: item.optional(),
  workflow_job: item.optional(),
  workflow_run: item.optional(),
  deployment: item.optional(),
  deployment_status: item.optional(),
  alert: item.optional(),
  ref_type: z.enum(["branch", "tag", "repository"]).optional(),
  ref: z.string().max(1024).optional(),
  after: z.string().max(64).optional(),
  sha: z.string().max(64).optional()
})
const supported = new Set([
  "pull_request",
  "pull_request_review",
  "pull_request_review_comment",
  "pull_request_review_thread",
  "issues",
  "issue_comment",
  "workflow_run",
  "workflow_job",
  "check_suite",
  "check_run",
  "status",
  "push",
  "create",
  "delete",
  "deployment",
  "deployment_status",
  "release",
  "code_scanning_alert",
  "dependabot_alert",
  "secret_scanning_alert",
  "merge_group"
])
export const githubPush = new Hono<{ Bindings: RealtimeBindings }>()
githubPush.on(
  "POST",
  ["/push/github", "/hooks/push/github"],
  bodyLimit({ maxSize: bodyLimitBytes }),
  async (c) => {
    const secret = c.env.GITHUB_PLUGIN_WEBHOOK_SECRET
    if (!secret) return c.notFound()
    const raw = await c.req.text()
    const signature = c.req.header("x-hub-signature-256")
    if (
      !signature?.startsWith("sha256=") ||
      !(await signedWithHmac(secret, raw, signature.slice(7)))
    )
      return c.json({ error: "Invalid signature" }, 401)
    const kind = c.req.header("x-github-event")
    const id = c.req.header("x-github-delivery")
    if (!kind || !id) return c.json({ error: "Missing headers" }, 400)
    if (!supported.has(kind)) return c.body(null, 204)
    const parsed = delivery.safeParse(parseBody(raw))
    if (!parsed.success) return c.json({ error: "Invalid GitHub delivery" }, 400)
    const ping = signalFor(parsed.data, id, kind)
    await relayPing(c.env, "github", String(ping.repoId), ping, c.req.raw)
    return c.body(null, 202)
  }
)

const parseBody = (raw: string): unknown => {
  try {
    return JSON.parse(raw) as unknown
  } catch {
    return undefined
  }
}
const signalFor = (data: z.infer<typeof delivery>, id: string, kind: string) => ({
  id,
  kind,
  repoId: data.repository.id,
  action: data.action,
  number: data.pull_request?.number ?? data.issue?.number,
  merged: data.pull_request?.merged,
  refType: data.ref_type,
  ref: data.ref,
  sha: data.after ?? data.sha,
  runId: data.workflow_run?.id,
  jobId: data.workflow_job?.id,
  state: data.state,
  suiteId: data.check_suite?.id,
  checkId: data.check_run?.id,
  commentId: data.comment?.id,
  reviewId: data.review?.id,
  releaseId: data.release?.id,
  deploymentId: data.deployment?.id,
  statusId: data.deployment_status?.id,
  alertNumber: data.alert?.number
})
