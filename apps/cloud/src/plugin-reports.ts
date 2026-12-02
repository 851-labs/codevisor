import type { CloudQueries } from "@codevisor/cloud-db"
import { pluginReports } from "@codevisor/cloud-db/schema"
import { and, eq, isNull } from "drizzle-orm"

import type { CloudEnv } from "./env.js"
import { pluginPageUrl, pluginPublisher } from "./plugin-ids.js"
import type { PluginReport } from "./plugin-moderation-store.js"

export const notifyPluginReports = async (
  env: CloudEnv,
  db: CloudQueries = env.DB
): Promise<void> => {
  const webhook = reportWebhook(env)
  if (webhook === undefined) return

  const pending = await pendingReports(db)
  for (const report of pending) await deliverReport(env, db, webhook, report)
}

type PendingReport = PluginReport

const slackTimeoutMs = 5000
const pendingBatchSize = 20

const reportWebhook = (env: CloudEnv): URL | undefined => {
  if (!env.PLUGIN_REPORT_SLACK_WEBHOOK) return undefined

  const url = new URL(env.PLUGIN_REPORT_SLACK_WEBHOOK)
  if (!isSlackWebhook(url)) throw new Error("Invalid plugin report webhook configuration")
  return url
}

const isSlackWebhook = (url: URL): boolean =>
  url.origin === "https://hooks.slack.com" && url.pathname.startsWith("/services/")

const deliverReport = async (
  env: CloudEnv,
  db: CloudQueries,
  webhook: URL,
  report: PendingReport
) => {
  const claimedAt = Date.now()
  if (!(await claimReport(db, report.id, claimedAt))) return

  const delivered = await postToSlack(env, webhook, report).catch(() => false)
  if (!delivered) await releaseReport(db, report.id, claimedAt)
}

const claimReport = async (db: CloudQueries, id: string, claimedAt: number): Promise<boolean> => {
  const claimed = await db
    .update(pluginReports)
    .set({ notifiedAt: claimedAt })
    .where(and(eq(pluginReports.id, id), isNull(pluginReports.notifiedAt)))
    .returning({ id: pluginReports.id })
  return claimed.length > 0
}

const releaseReport = async (db: CloudQueries, id: string, claimedAt: number): Promise<void> => {
  await db
    .update(pluginReports)
    .set({ notifiedAt: null })
    .where(and(eq(pluginReports.id, id), eq(pluginReports.notifiedAt, claimedAt)))
}

const postToSlack = async (env: CloudEnv, webhook: URL, report: PendingReport) => {
  const response = await (env.PLUGIN_REPORT_FETCH ?? fetch)(webhook.toString(), {
    method: "POST",
    headers: { "content-type": "application/json" },
    signal: AbortSignal.timeout(slackTimeoutMs),
    body: JSON.stringify({
      blocks: [{ type: "section", text: { type: "plain_text", text: reportText(report) } }]
    })
  })
  return response.ok
}

const reportText = (report: PendingReport): string =>
  [
    `Plugin report: ${report.pluginName}`,
    `Plugin: ${report.pluginId}`,
    `Publisher: ${pluginPublisher(report.pluginId)}`,
    `Page: ${pluginPageUrl(report.pluginId)}`,
    `Reason: ${report.reason}`,
    report.details,
    `Report: ${report.id}`
  ].join("\n")

const pendingReports = (db: CloudQueries): Promise<PendingReport[]> =>
  db
    .select({
      id: pluginReports.id,
      pluginId: pluginReports.pluginId,
      pluginName: pluginReports.pluginName,
      reason: pluginReports.reason,
      details: pluginReports.details
    })
    .from(pluginReports)
    .where(isNull(pluginReports.notifiedAt))
    .orderBy(pluginReports.createdAt)
    .limit(pendingBatchSize)
