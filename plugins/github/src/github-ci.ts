import { z } from "zod"

import { type GitHubApi, type Row, repoPath, repository, row, rows } from "./github-api.js"

const contexts = `contexts(first:100,after:$after){
 pageInfo{hasNextPage endCursor}
 nodes{
   ... on CheckRun {id databaseId name status conclusion detailsUrl isRequired(pullRequestNumber:$number) checkSuite{app{databaseId} workflowRun{databaseId runAttempt}}}
   ... on StatusContext {id context state targetUrl isRequired(pullRequestNumber:$number)}
 }
}`
const query = `query PullChecks($owner:String!,$name:String!,$number:Int!,$after:String){
 repository(owner:$owner,name:$name){pullRequest(number:$number){
   id url number state isDraft headRefOid baseRefName updatedAt mergeable mergeStateStatus reviewDecision
   baseRef{branchProtectionRule{requiredStatusCheckContexts}}
   statusCheckRollup{ id ${contexts} }
   potentialMergeCommit{oid statusCheckRollup{ id ${contexts} }}
 }}
}`
const continuation = `query MoreChecks($id:ID!,$number:Int!,$after:String){
 node(id:$id){... on StatusCheckRollup{${contexts}}}
}`
export const pullInput = z.object({
  repo: repository,
  number: z.number().int().positive(),
  checks: z.enum(["all", "required"]).default("all")
})
export type PullInput = z.infer<typeof pullInput>

export const pullChecks = async (api: GitHubApi, input: PullInput) => {
  const [owner, name] = input.repo.split("/")
  const data = await api.graphql(query, { owner, name, number: input.number })
  const pull = row(row(data.repository).pullRequest)
  if (!pull.headRefOid) throw new Error("Pull request unavailable")
  const merge = row(pull.potentialMergeCommit)
  const useMerge = rows(row(row(merge.statusCheckRollup).contexts).nodes).length > 0
  const rollup = row(useMerge ? merge.statusCheckRollup : pull.statusCheckRollup)
  const checks = await allContexts(api, rollup, input.number)
  const expected = await requiredNames(api, input.repo, pull)
  const missing = expected?.filter((rule) => !checks.some((check) => matches(rule, check))) ?? []
  const selected = checks.filter((check) => input.checks === "all" || check.required)
  const failed = selected.filter((check) => check.result === "failed")
  const pending = selected.filter((check) => check.result === "pending")
  const complete =
    selected.length > 0 &&
    !pending.length &&
    !missing.length &&
    (expected !== undefined || input.checks === "all")
  const result = verdict(selected, failed, complete)
  return {
    repo: input.repo,
    number: input.number,
    headSha: pull.headRefOid,
    sha: useMerge ? merge.oid : pull.headRefOid,
    url: pull.url,
    state: pull.state,
    updatedAt: String(pull.updatedAt),
    reviewDecision: pull.reviewDecision,
    mergeState: pull.mergeStateStatus,
    mergeable: canMerge(pull),
    conflicted: pull.mergeable === "CONFLICTING",
    result,
    complete,
    requirementsKnown: expected !== undefined,
    missing,
    failed,
    pending,
    checks
  }
}

const allContexts = async (api: GitHubApi, rollup: Row, number: number) => {
  let page = row(rollup.contexts)
  const nodes = rows(page.nodes)
  while (row(page.pageInfo).hasNextPage) {
    const more = await api.graphql(continuation, {
      id: rollup.id,
      number,
      after: row(page.pageInfo).endCursor
    })
    page = row(row(more.node).contexts)
    if (!page.nodes) throw new Error("The checks changed during pagination. Retry.")
    nodes.push(...rows(page.nodes))
  }
  return nodes.map(checkOf)
}

const canMerge = (pr: Row) =>
  pr.state === "OPEN" &&
  !pr.isDraft &&
  pr.mergeable === "MERGEABLE" &&
  ["CLEAN", "HAS_HOOKS"].includes(String(pr.mergeStateStatus))

const passing = new Set(["SUCCESS", "NEUTRAL", "SKIPPED"])
const failing = new Set(["FAILURE", "ERROR", "TIMED_OUT", "STARTUP_FAILURE", "ACTION_REQUIRED"])
const resultOf = (state: string) => {
  if (passing.has(state)) return "passed"
  if (failing.has(state)) return "failed"
  if (state === "CANCELLED" || state === "STALE") return "cancelled"
  return "pending"
}
const checkOf = (context: Row) => {
  const suite = row(context.checkSuite)
  const run = row(suite.workflowRun)
  const state = String(context.conclusion ?? context.state ?? context.status)
  return {
    id: context.id,
    name: String(context.name ?? context.context),
    state,
    result: resultOf(state),
    required: context.isRequired === true,
    url: context.detailsUrl ?? context.targetUrl,
    appId: row(suite.app).databaseId,
    runId: run.databaseId,
    attempt: run.runAttempt,
    checkId: context.databaseId
  }
}
type Check = ReturnType<typeof checkOf>
interface Requirement {
  name: string
  appId?: number
}
const matches = (rule: Requirement, check: Check) =>
  check.required && rule.name === check.name && (!rule.appId || check.appId === rule.appId)

const requiredNames = async (
  api: GitHubApi,
  repo: string,
  pr: Row
): Promise<Requirement[] | undefined> => {
  const classic = row(row(pr.baseRef).branchProtectionRule).requiredStatusCheckContexts
  const expected: Requirement[] = Array.isArray(classic)
    ? classic.map((name) => ({ name: String(name) }))
    : []
  const branch = encodeURIComponent(String(pr.baseRefName))
  const path = repoPath(repo) + "/rules/branches/" + branch + "?per_page=100"
  const rules = await api.request(path).catch(() => undefined)
  if (!Array.isArray(rules) || rules.length >= 100) return undefined
  for (const rule of rows(rules)) {
    if (rule.type !== "required_status_checks") continue
    for (const check of rows(row(rule.parameters).required_status_checks)) {
      const app = Number(check.integration_id)
      expected.push({ name: String(check.context), ...(app > 0 ? { appId: app } : {}) })
    }
  }
  return expected
}
const verdict = (selected: Check[], failed: Check[], complete: boolean) => {
  if (failed.length) return "failed"
  if (!complete) return "pending"
  if (selected.some((check) => check.result === "cancelled")) return "cancelled"
  return "passed"
}
