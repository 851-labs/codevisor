import { expect, it } from "vitest"

import { githubApi, type Row } from "./github-api.js"
import { signalData } from "./github-signals.js"

const repo = "demo/widgets"
const fromGitHub = (resources: Record<string, Row>) =>
  githubApi(async (url) => {
    const resource = resources[url.slice(("https://api.github.com/repos/" + repo).length)]
    if (!resource) throw new Error("Unexpected lookup " + url)
    return Response.json(resource)
  }, "token")

const pull = { number: 3, head: { sha: "abc", ref: "feature" }, base: { ref: "main" } }
const api = fromGitHub({
  "": { id: 42, name: "widgets" },
  "/pulls/3": pull,
  "/pulls/3/reviews/5": { state: "CHANGES_REQUESTED", user: { login: "reviewer" } },
  "/pulls/3/reviews/6": { state: "APPROVED" },
  "/pulls/comments/7": { html_url: "inline" },
  "/issues/comments/7": { html_url: "conversation" },
  "/issues/4": { labels: [{ name: "bug" }], title: "Broken" },
  "/check-runs/8": { conclusion: "failure", details_url: "job", head_sha: "sha" },
  "/check-suites/9": { status: "completed", conclusion: "success" },
  "/releases/10": { name: "v1" },
  "/deployments/11": { environment: "staging" },
  "/deployments/11/statuses/1": { state: "error" },
  "/deployments/11/statuses/2": { state: "success" }
})
it.each<[string, Row, Row]>([
  [
    "pull_request.merged",
    { kind: "pull_request", action: "closed", number: 3, merged: true },
    { headSha: "abc", base: "main", branch: "feature" }
  ],
  [
    "pull_request.updated",
    { kind: "pull_request", action: "synchronize", number: 3 },
    { headSha: "abc" }
  ],
  [
    "pull_request.changes_requested",
    { kind: "pull_request_review", action: "submitted", number: 3, reviewId: 5 },
    { author: "reviewer", state: "CHANGES_REQUESTED" }
  ],
  [
    "review_thread.resolved",
    { kind: "pull_request_review_thread", action: "resolved", number: 3 },
    { branch: "feature" }
  ],
  [
    "review_comment.created",
    { kind: "pull_request_review_comment", action: "created", commentId: 7 },
    { url: "inline" }
  ],
  [
    "comment.created",
    { kind: "issue_comment", action: "created", commentId: 7 },
    { url: "conversation" }
  ],
  ["issue.updated", { kind: "issues", action: "labeled", number: 4 }, { labels: ["bug"] }],
  [
    "check_run.changed",
    { kind: "check_run", action: "completed", checkId: 8 },
    { conclusion: "failure", url: "job", headSha: "sha" }
  ],
  [
    "check_suite.completed",
    { kind: "check_suite", action: "completed", suiteId: 9 },
    { conclusion: "success" }
  ],
  ["release.published", { kind: "release", action: "published", releaseId: 10 }, { title: "v1" }],
  [
    "deployment.created",
    { kind: "deployment", action: "created", deploymentId: 11 },
    { environment: "staging" }
  ],
  [
    "deployment.failed",
    { kind: "deployment_status", deploymentId: 11, statusId: 1 },
    { state: "error" }
  ],
  [
    "deployment.succeeded",
    { kind: "deployment_status", deploymentId: 11, statusId: 2 },
    { state: "success" }
  ],
  [
    "branch.deleted",
    { kind: "delete", refType: "branch", ref: "old" },
    { title: "widgets", ref: "old" }
  ],
  [
    "security_alert.created",
    { kind: "dependabot_alert", action: "created", alertNumber: 4 },
    { title: "widgets", alertNumber: 4 }
  ]
])("hydrates %s with the selected account's repository data", async (name, ping, expected) => {
  expect(await signalData(api, { repo }, name, ping)).toMatchObject(expected)
})

it.each<[string, Row]>([
  ["pull_request.merged", { kind: "pull_request", action: "closed", number: 3, merged: false }],
  [
    "pull_request.changes_requested",
    { kind: "pull_request_review", action: "submitted", number: 3, reviewId: 6 }
  ],
  ["issue.updated", { kind: "issues", action: "opened", number: 4 }],
  ["deployment.failed", { kind: "deployment_status", deploymentId: 11, statusId: 2 }],
  ["deployment.succeeded", { kind: "deployment_status", deploymentId: 11, statusId: 1 }],
  ["security_alert.created", { kind: "code_scanning_alert", action: "fixed" }]
])("ignores related activity that does not satisfy %s", async (name, ping) => {
  expect(await signalData(api, { repo }, name, ping)).toBeUndefined()
})

it("filters jobs by the parent workflow and reports the job's own outcome", async () => {
  const jobs = fromGitHub({
    "/actions/jobs/13": {
      id: 13,
      name: "lint",
      run_id: 21,
      status: "completed",
      conclusion: "failure"
    },
    "/actions/runs/21": {
      id: 21,
      run_attempt: 2,
      name: "CI",
      path: ".github/workflows/ci.yml",
      status: "in_progress",
      head_sha: "abc",
      head_branch: "fix",
      event: "pull_request"
    }
  })
  const ping = { kind: "workflow_job", jobId: 13, action: "completed" }
  const filter = {
    repo,
    runId: 21,
    workflow: "ci.yml",
    headSha: "abc",
    branch: "fix",
    trigger: "pull_request"
  }
  const job = (args: Row) => signalData(jobs, args, "workflow_job.completed", ping)
  expect(await job(filter)).toMatchObject({
    title: "lint",
    status: "completed",
    conclusion: "failure",
    runId: 21,
    attempt: 2,
    workflow: "CI"
  })
  for (const other of [
    { branch: "main" },
    { headSha: "old" },
    { runId: 12 },
    { trigger: "push" },
    { workflow: "build.yml" }
  ])
    expect(await job({ ...filter, ...other })).toBeUndefined()
})
