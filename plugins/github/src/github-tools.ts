import { errorResult, jsonResult, structuredResult } from "@codevisor/plugin-kit"
import type { Tool } from "@modelcontextprotocol/server"
import { z } from "zod"

import { type GitHubApi, type Row, row } from "./github-api.js"
import { pullChecks, pullInput } from "./github-ci.js"
import { type Action, operationTools, restAction } from "./github-rest.js"

const named: Record<string, string> = {
  get_me: "users/get-authenticated",
  search_code: "search/code",
  search_repositories: "search/repos",
  search_issues_and_pull_requests: "search/issues-and-pull-requests",
  search_commits: "search/commits",
  search_users: "search/users",
  get_repository: "repos/get",
  list_repositories: "repos/list-for-authenticated-user",
  create_repository: "repos/create-for-authenticated-user",
  update_repository: "repos/update",
  fork_repository: "repos/create-fork",
  get_content: "repos/get-content",
  save_file: "repos/create-or-update-file-contents",
  delete_file: "repos/delete-file",
  list_branches: "repos/list-branches",
  create_ref: "git/create-ref",
  list_commits: "repos/list-commits",
  get_commit: "repos/get-commit",
  compare_commits: "repos/compare-commits",
  list_issues: "issues/list-for-repo",
  get_issue: "issues/get",
  create_issue: "issues/create",
  update_issue: "issues/update",
  add_labels: "issues/add-labels",
  list_comments: "issues/list-comments",
  create_comment: "issues/create-comment",
  update_comment: "issues/update-comment",
  list_pull_requests: "pulls/list",
  get_pull_request: "pulls/get",
  create_pull_request: "pulls/create",
  update_pull_request: "pulls/update",
  merge_pull_request: "pulls/merge",
  list_pull_request_files: "pulls/list-files",
  request_reviewers: "pulls/request-reviewers",
  list_reviews: "pulls/list-reviews",
  create_review: "pulls/create-review",
  submit_review: "pulls/submit-review",
  list_review_comments: "pulls/list-review-comments",
  create_review_comment: "pulls/create-review-comment",
  reply_to_review_comment: "pulls/create-reply-for-review-comment",
  list_workflows: "actions/list-repo-workflows",
  list_runs: "actions/list-workflow-runs-for-repo",
  get_run: "actions/get-workflow-run",
  list_jobs: "actions/list-jobs-for-workflow-run",
  get_job: "actions/get-job-for-workflow-run",
  get_job_logs: "actions/download-job-logs-for-workflow-run",
  list_artifacts: "actions/list-workflow-run-artifacts",
  download_artifact: "actions/download-artifact",
  rerun_failed_jobs: "actions/re-run-workflow-failed-jobs",
  rerun_workflow: "actions/re-run-workflow",
  cancel_workflow: "actions/cancel-workflow-run",
  dispatch_workflow: "actions/create-workflow-dispatch",
  list_check_runs: "checks/list-for-ref",
  list_check_annotations: "checks/list-annotations",
  list_releases: "repos/list-releases",
  create_release: "repos/create-release",
  update_release: "repos/update-release",
  list_deployments: "repos/list-deployments",
  create_deployment: "repos/create-deployment",
  list_teams: "teams/list",
  list_projects: "projects/list-for-org",
  list_security_alerts: "code-scanning/list-alerts-for-repo",
  list_dependabot_alerts: "dependabot/list-alerts-for-repo"
}

const mutation = (name: string): Action => {
  const field = name[0]!.toLowerCase() + name.slice(1)
  return {
    description:
      name.replaceAll(/([a-z])([A-Z])/g, "$1 $2") +
      " using GitHub GraphQL node IDs. Pass the fields of " +
      name +
      "Input as input.",
    properties: { input: { type: "object", additionalProperties: true } },
    required: ["input"],
    read: false,
    run: (api, args) =>
      api.graphql(`mutation($input:${name}Input!){${field}(input:$input){clientMutationId}}`, {
        input: { ...row(args.input), clientMutationId: name }
      })
  }
}
const graphTools: Record<string, Action> = {
  enable_auto_merge: mutation("EnablePullRequestAutoMerge"),
  disable_auto_merge: mutation("DisablePullRequestAutoMerge"),
  enqueue_pull_request: mutation("EnqueuePullRequest"),
  dequeue_pull_request: mutation("DequeuePullRequest"),
  convert_to_draft: mutation("ConvertPullRequestToDraft"),
  mark_ready_for_review: mutation("MarkPullRequestReadyForReview"),
  resolve_review_thread: mutation("ResolveReviewThread"),
  unresolve_review_thread: mutation("UnresolveReviewThread"),
  create_discussion: mutation("CreateDiscussion"),
  update_discussion: mutation("UpdateDiscussion"),
  add_discussion_comment: mutation("AddDiscussionComment"),
  mark_discussion_answer: mutation("MarkDiscussionCommentAsAnswer"),
  create_project: mutation("CreateProjectV2"),
  update_project: mutation("UpdateProjectV2"),
  update_project_field: mutation("UpdateProjectV2ItemFieldValue"),
  list_discussions: {
    description: "Read discussions, categories and repository node ID.",
    read: true,
    properties: { repo: { type: "string" }, after: { type: "string" } },
    required: ["repo"],
    run: (api, args) =>
      queryRepo(
        api,
        args,
        `id discussionCategories(first:50){nodes{id name}}
 discussions(first:25,after:$after){nodes{id title url number} pageInfo{endCursor hasNextPage}}`
      )
  },
  list_review_threads: {
    description: "Get inline review threads with IDs, resolution and comments.",
    read: true,
    properties: {
      repo: { type: "string" },
      number: { type: "integer" },
      after: { type: "string" }
    },
    required: ["repo", "number"],
    run: (api, args) =>
      queryRepo(
        api,
        args,
        `pullRequest(number:$number){ reviewThreads(first:50,after:$after){pageInfo{endCursor hasNextPage}
    nodes{id isResolved path comments(first:20){nodes{id body url}}}}}`,
        true
      )
  },
  get_pull_request_checks: {
    description:
      "Check CI and merge readiness on the current PR revision. Includes required checks, external statuses, failures and Actions job links.",
    properties: {
      repo: { type: "string" },
      number: { type: "integer" },
      checks: { type: "string", enum: ["all", "required"] }
    },
    required: ["repo", "number"],
    read: true,
    run: (api, args) => pullChecks(api, pullInput.parse(args))
  }
}

const queryRepo = (api: GitHubApi, args: Row, fields: string, numbered = false) => {
  const [owner, name] = String(args.repo).split("/")
  const arg = numbered ? ",$number:Int!" : ""
  return api.graphql(
    `query($owner:String!,$name:String!,$after:String${arg}){repository(owner:$owner,name:$name){${fields}}}`,
    { owner, name, number: args.number, after: args.after }
  )
}

const actions = new Map(Object.entries({ ...graphTools, ...operationTools }))
for (const [name, operation] of Object.entries(named)) actions.set(name, restAction(operation))

export const githubTools: Tool[] = Array.from(actions, ([name, action]) => ({
  name,
  description: action.description,
  inputSchema: {
    type: "object",
    properties: z.record(z.string(), z.json()).parse(action.properties),
    required: action.required,
    additionalProperties: false
  },
  annotations: { readOnlyHint: action.read, openWorldHint: true, destructiveHint: !action.read }
}))

export const runGitHubTool = async (api: GitHubApi, name: string, args: Row) => {
  const action = actions.get(name)
  if (!action) return errorResult("Unknown GitHub tool")
  try {
    for (const key of action.required)
      if (!Object.hasOwn(args, key)) throw new Error("Missing " + key)
    const value = await action.run(api, args)
    if (typeof value === "object" && value !== null && !Array.isArray(value))
      return structuredResult(row(value))
    return jsonResult(value)
  } catch (error) {
    if (error instanceof z.ZodError)
      return errorResult(
        "Invalid GitHub arguments: " + error.issues.map((i) => i.path.join(".")).join(", ")
      )
    return errorResult(error instanceof Error ? error.message : "GitHub request failed")
  }
}
