import { type GitHubApi, type Row, repoPath, row, rows } from "./github-api.js"

const aliases: Record<string, string> = {
  "pull_request.synchronize": "pull_request.synchronized",
  "pull_request.edited": "pull_request.updated",
  "pull_request_review.submitted": "review.submitted",
  "pull_request_review_comment.created": "review_comment.created",
  "pull_request_review_thread.resolved": "review_thread.resolved",
  "issues.edited": "issue.updated",
  "issue_comment.created": "comment.created",
  "workflow_run.in_progress": "workflow_run.started",
  "workflow_job.in_progress": "workflow_job.started",
  status: "commit_status.changed",
  push: "push.created",
  deployment_status: "deployment.status_changed",
  "deployment_status.created": "deployment.status_changed"
}
export const matchesTopic = (name: string, p: Row) => {
  const kind = String(p.kind)
  const key = [kind, p.action].filter(Boolean).join(".")
  if (name === "issue.updated") return kind === "issues" && p.action !== "opened"
  if (name === "pull_request.updated") return kind === "pull_request" && p.action !== "opened"
  if (name === kind + ".changed") return true
  if (name === "pull_request.merged") return p.merged === true && key === "pull_request.closed"
  if (name === "pull_request.changes_requested") return key === "pull_request_review.submitted"
  if (name === "security_alert.created") return kind.endsWith("_alert") && p.action === "created"
  if (name === "deployment.failed" || name === "deployment.succeeded")
    return kind === "deployment_status"
  if (kind === "create" || kind === "delete") return name === String(p.refType) + "." + kind + "d"
  return name === (aliases[key] ?? key.replace(/^issues\./, "issue."))
}

const resource = (p: Row) => {
  switch (p.kind) {
    case "issues":
      return "/issues/" + p.number
    case "pull_request":
      return "/pulls/" + p.number
    case "pull_request_review":
      return "/pulls/" + p.number + "/reviews/" + p.reviewId
    case "pull_request_review_thread":
      return "/pulls/" + p.number
    case "issue_comment":
      return "/issues/comments/" + p.commentId
    case "pull_request_review_comment":
      return "/pulls/comments/" + p.commentId
    case "workflow_run":
      return "/actions/runs/" + p.runId
    case "workflow_job":
      return "/actions/jobs/" + p.jobId
    case "check_suite":
      return "/check-suites/" + p.suiteId
    case "check_run":
      return "/check-runs/" + p.checkId
    case "release":
      return "/releases/" + p.releaseId
    case "deployment":
      return "/deployments/" + p.deploymentId
    case "deployment_status":
      return "/deployments/" + p.deploymentId + "/statuses/" + p.statusId
    default:
      return ""
  }
}
export const signalData = async (api: GitHubApi, args: Row, name: string, p: Row) => {
  if (!matchesTopic(name, p) || (args.number !== undefined && args.number !== p.number))
    return undefined
  const path = repoPath(args.repo)
  const item = row(await api.request(path + resource(p)))
  if (name === "pull_request.changes_requested" && item.state !== "CHANGES_REQUESTED")
    return undefined
  if (name === "deployment.failed" && item.state !== "failure" && item.state !== "error")
    return undefined
  if (name === "deployment.succeeded" && item.state !== "success") return undefined
  if (p.kind === "workflow_job") {
    const run = row(await api.request(path + "/actions/runs/" + item.run_id))
    if (!matchesRun(args, run)) return undefined
    return {
      ...runData(run),
      jobId: item.id,
      title: item.name,
      status: item.status,
      conclusion: item.conclusion,
      url: item.html_url
    }
  }
  if (p.kind === "workflow_run") {
    if (!matchesRun(args, item)) return undefined
    return runData(item)
  }
  return {
    ...summary(item),
    ...p,
    state: item.state ?? p.state,
    status: item.status,
    conclusion: item.conclusion,
    headSha: row(item.head).sha ?? item.head_sha,
    base: row(item.base).ref,
    branch: row(item.head).ref,
    environment: item.environment
  }
}
export const summary = (item: Row) => ({
  title: item.title ?? item.name,
  url: item.html_url ?? item.details_url,
  author: row(item.user).login,
  labels: rows(item.labels).map((l) => l.name),
  number: item.number
})
export const matchesRun = (a: Row, r: Row) =>
  (!a.runId || a.runId === r.id) &&
  (!a.headSha || a.headSha === r.head_sha) &&
  (!a.branch || a.branch === r.head_branch) &&
  (!a.trigger || a.trigger === r.event) &&
  (!a.workflow ||
    [r.name, String(r.workflow_id), String(r.path).split("/").at(-1)].includes(a.workflow))
export const runData = (r: Row) => ({
  workflow: r.name,
  runId: r.id,
  attempt: r.run_attempt,
  headSha: r.head_sha,
  status: r.status,
  conclusion: r.conclusion,
  url: r.html_url,
  branch: r.head_branch,
  trigger: r.event
})
