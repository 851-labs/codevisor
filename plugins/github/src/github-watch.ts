import { randomUUID } from "node:crypto"

import {
  createEventStreams,
  type Clock,
  type EventsStreamParams,
  type StreamExtra,
  invalidParamsError,
  eventTypeNamed,
  type WebhookParams
} from "@codevisor/plugin-kit"

import { type GitHubApi, type Row, row, rows, repoPath } from "./github-api.js"
import { pullChecks, pullInput } from "./github-ci.js"
import { derived, eventTypes, schema } from "./github-events.js"
import { matchesRun, runData, signalData, summary } from "./github-signals.js"

const hour = 3600000
const refreshMs = 60000
const relevant = new Set([
  "pull_request",
  "pull_request_review",
  "check_run",
  "check_suite",
  "workflow_job",
  "workflow_run",
  "status",
  "push",
  "merge_group"
])
interface Watch {
  account: string
  repoId: unknown
  receive: (p: Row, api: GitHubApi) => Promise<void>
}
export const createWatches = (clock: Clock) => {
  const watches = new Set<Watch>()
  const prepare = async (api: GitHubApi, name: string, args: Row) => {
    eventTypeNamed(eventTypes, name)
    const input = schema(name).strict().safeParse(args)
    if (!input.success) throw invalidParamsError(input.error.message)
    const path = repoPath(input.data.repo)
    const repo = row(await api.request(path))
    if (!repo.id) throw invalidParamsError("Repository unavailable")
    if (derived.includes(name)) await api.request(path + "/pulls/" + args.number)
    return { ...input.data, repoId: repo.id, watchId: randomUUID(), since: clock.now() }
  }
  const open = async (
    api: GitHubApi,
    account: string,
    params: EventsStreamParams,
    extra: StreamExtra
  ) => {
    const { name } = params
    const args = params.arguments ?? {}
    eventTypeNamed(eventTypes, name)
    schema(name).parse(args)
    const watch = makeWatch(clock, api, params, extra)
    const entry = { account, repoId: args.repoId, receive: watch.receive }
    watches.add(entry)
    try {
      return await watch.open(account)
    } finally {
      watches.delete(entry)
    }
  }
  const receive = async (api: GitHubApi, account: string, params: WebhookParams) => {
    if (
      params.ingress !== "github" ||
      params.request.headers["x-codevisor-verified-github"] !== "1"
    )
      return { status: 401 }
    const p = row(JSON.parse(Buffer.from(params.request.body, "base64").toString()))
    const targets = [...watches].filter((w) => w.account === account && w.repoId === p.repoId)
    await Promise.all(targets.map((w) => w.receive(p, api)))
    return { status: 200 }
  }
  return { prepare, open, receive }
}

const makeWatch = (
  clock: Clock,
  api: GitHubApi,
  params: EventsStreamParams,
  extra: StreamExtra
) => {
  const { name } = params
  const args = params.arguments ?? {}
  const key = String(args.watchId)
  const initial = row(JSON.parse(params.cursor ?? "{}"))
  let cursor = initial
  const streams = createEventStreams({ clock, heartbeatCursor: () => JSON.stringify(cursor) })
  const recent = new Set<string>()
  const emit = (id: string, data: Row) => {
    if (recent.has(id)) return
    if (recent.size >= 500) recent.delete(recent.values().next().value!)
    recent.add(id)
    streams.publish(
      {
        name,
        eventId: key + ":" + id,
        timestamp: new Date(clock.now()).toISOString(),
        data: { ...data, repo: args.repo },
        cursor: JSON.stringify(cursor)
      },
      () => true
    )
  }
  const inspect = async (client: GitHubApi) => {
    const result = await pullChecks(client, pullInput.parse(args))
    const match = decision(name, result, clock.now(), Number(args.staleHours ?? 72))
    if (!match) {
      cursor = {}
      return
    }
    const attempts = result.checks.filter((c) => c.runId).map((c) => Number(c.attempt ?? 1))
    const attempt = Math.max(1, ...attempts)
    const identity = JSON.stringify([result.sha, match, attempt])
    if (cursor.identity === identity) return
    cursor = { identity }
    emit(randomUUID(), { ...result, result: match })
  }
  const scan = async (client: GitHubApi) => {
    if (derived.includes(name)) return inspect(client)
    const path = repoPath(args.repo)
    const since = Number(cursor.since ?? args.since)
    const next = clock.now() - 1000
    if (name.startsWith("workflow_run.")) {
      const runs = rows(
        row(await client.request(path + "/actions/runs?per_page=100")).workflow_runs
      )
      for (const r of runs) {
        if (!matchesRun(args, r)) continue
        if (!args.headSha && !args.runId && Date.parse(String(r.updated_at)) < since) continue
        const action = runAction(r.status)
        if (name === "workflow_run.changed" || name === "workflow_run." + action)
          emit(runKey(r), runData(r))
      }
    }
    if (name.startsWith("workflow_run.")) cursor = { since: next }
    if (name !== "issue.opened" && name !== "pull_request.opened") return
    const route = name === "issue.opened" ? "/issues" : "/pulls"
    const fresh: Row[] = []
    for (let page = 1; ; page++) {
      const list = rows(
        await client.request(
          path + route + "?state=all&sort=created&direction=desc&per_page=100&page=" + page
        )
      )
      const batch = list.filter((item) => Date.parse(String(item.created_at)) >= since)
      fresh.push(...batch)
      if (batch.length < 100) break
    }
    for (const item of fresh.toReversed()) {
      if (item.pull_request) continue
      if (!args.number || item.number === args.number) emit(String(item.number), summary(item))
    }
    cursor = { since: next }
  }
  let pending = Promise.resolve()
  const enqueue = (work: () => Promise<void>) => {
    const task = pending.then(work)
    pending = task.catch(() => undefined)
    return task
  }
  let scheduled: Promise<void> | undefined
  const receive = async (p: Row, client: GitHubApi) => {
    if (derived.includes(name)) {
      if (!relevant.has(String(p.kind)) || (p.number && p.number !== args.number)) return
      scheduled ??= enqueue(() => {
        scheduled = undefined
        return inspect(client)
      })
      return scheduled
    }
    return enqueue(async () => {
      const data: Row | undefined = await signalData(client, args, name, p)
      if (!data) return
      let id = String(p.id)
      if (name.endsWith(".opened")) id = String(p.number)
      if (name.startsWith("workflow_run.")) id = [data.runId, data.attempt, data.status].join("-")
      emit(id, data)
    })
  }
  const refresh = () => {
    void enqueue(() => scan(api)).catch(() => undefined)
  }
  const open = async (accountId: string) => {
    const closed = streams.open(
      {
        name,
        accountId,
        position: { cursor: params.cursor ?? null, truncated: false },
        backlog: [],
        lifetimeMs: hour
      },
      extra
    )
    const stop = clock.every(refreshMs, refresh)
    refresh()
    try {
      return await closed
    } finally {
      stop()
    }
  }
  return { open, receive }
}
const runKey = (r: Row) => [r.id, r.run_attempt, r.status].join("-")
const runAction = (s: unknown) => {
  if (s === "completed") return "completed"
  if (s === "in_progress") return "started"
  return "requested"
}
const decision = (
  name: string,
  r: Awaited<ReturnType<typeof pullChecks>>,
  now: number,
  hours: number
) => {
  if (r.state !== "OPEN") return name === "pull_request.ci_result" ? "closed" : undefined
  switch (name) {
    case "pull_request.ci_failed":
      return r.result === "failed" ? r.result : undefined
    case "pull_request.ci_passed":
      return r.result === "passed" ? r.result : undefined
    case "pull_request.ci_completed":
      return r.complete ? r.result : undefined
    case "pull_request.ci_result":
      return r.result !== "pending" ? r.result : undefined
    case "pull_request.approved":
      return r.reviewDecision === "APPROVED" ? "approved" : undefined
    case "pull_request.mergeable":
      return r.mergeable ? "mergeable" : undefined
    case "pull_request.conflicted":
      return r.conflicted ? "conflicted" : undefined
    case "pull_request.stale":
      return now - Date.parse(r.updatedAt) >= hour * hours ? "stale" : undefined
    default:
      return undefined
  }
}
