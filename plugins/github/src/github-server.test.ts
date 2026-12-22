import { readFileSync } from "node:fs"

import { accountMeta } from "@codevisor/plugin-kit"
import {
  advertisedCapabilities,
  anyResult,
  connectClient,
  manualClock,
  openStream,
  servedCapabilities,
  toolText
} from "@codevisor/plugin-kit/test-support"
import { expect, it } from "vitest"

import type { Fetch } from "./github-api.js"
import { createGitHubServer } from "./github-server.js"

const meta = (id = "a") => ({ [accountMeta]: { id, accessToken: "secret-" + id, fields: {} } })
const repo = "acme/widgets"
it("publishes the same tools and events the machine can call", async () => {
  const { client } = await connectClient(createGitHubServer())
  const manifest: unknown = JSON.parse(
    readFileSync(new URL("../server.json", import.meta.url), "utf8")
  )
  expect(advertisedCapabilities(manifest)).toEqual(await servedCapabilities(client))
  await client.close()
})
it("opens a PR as the selected account, routes query parameters, and blocks writes through read tools", async () => {
  const calls: unknown[] = []
  const fetch: Fetch = async (url, init) => {
    calls.push([url, init.method, new Headers(init.headers).get("authorization"), init.body])
    return Response.json({ number: 3 })
  }
  const { client } = await connectClient(createGitHubServer({ fetch }))
  const call = (name: string, args: Record<string, unknown>) =>
    client.callTool({ name, arguments: args, _meta: meta("work") })
  const pr = await call("create_pull_request", { repo, head: "fix", base: "main", title: "Fix" })
  expect(pr.structuredContent).toMatchObject({ repo, number: 3 })
  const rejected = await call("read_operation", {
    operation: "issues/create",
    arguments: { repo, title: "unsafe" }
  })
  expect(rejected.isError).toBe(true)
  expect((await call("get_repository", { repo: "../evil" })).isError).toBe(true)
  expect(toolText(await call("search_operations", { query: "actions/list-jobs" }))).toContain(
    "actions/list-jobs-for-workflow-run"
  )
  await call("read_operation", { operation: "pulls/list", arguments: { repo, head: "a:b" } })
  expect(calls).toEqual([
    [
      "https://api.github.com/repos/acme/widgets/pulls",
      "POST",
      "Bearer secret-work",
      JSON.stringify({ head: "fix", base: "main", title: "Fix" })
    ],
    [
      "https://api.github.com/repos/acme/widgets/pulls?head=a%3Ab",
      "GET",
      "Bearer secret-work",
      undefined
    ]
  ])
  await client.close()
})
it("checks the current revision on subscribe and wakes once for a failed required job despite duplicate deliveries", async () => {
  let result = "SUCCESS"
  const fetch: Fetch = async (url) => {
    if (url.endsWith("/graphql"))
      return Response.json({
        data: {
          repository: {
            pullRequest: {
              headRefOid: "abc",
              baseRefName: "main",
              state: "OPEN",
              statusCheckRollup: {
                contexts: {
                  nodes: [
                    {
                      id: "job",
                      name: "build",
                      isRequired: true,
                      conclusion: result,
                      checkSuite: { workflowRun: { databaseId: 22, runAttempt: 1 } }
                    }
                  ]
                }
              }
            }
          }
        }
      })
    if (url.includes("/rules/")) return Response.json([])
    return Response.json({ id: 5 })
  }
  const subscription = await watch(fetch, "pull_request.ci_result", {
    number: 3,
    checks: "required"
  })
  expect(await subscription.next()).toMatchObject({ result: "passed", headSha: "abc" })
  result = "FAILURE"
  const ping = { kind: "check_run" }
  await subscription.deliver(ping, true, "other")
  expect(subscription.received()).toHaveLength(1)
  await subscription.deliver(ping)
  expect(await subscription.next()).toMatchObject({
    result: "failed",
    failed: [{ name: "build", runId: 22 }]
  })
  await subscription.deliver(ping)
  expect(subscription.received()).toHaveLength(2)
  await subscription.close()
})
it("recovers new issues opened during subscription setup without reporting old issues or PRs", async () => {
  const clock = manualClock()
  const created_at = new Date(clock.now()).toISOString()
  const fetch: Fetch = async (url) =>
    url.includes("/issues?")
      ? Response.json([
          { number: 8, created_at, pull_request: {} },
          { number: 7, title: "Regression", created_at },
          { number: 6, created_at: new Date(clock.now() - 60000).toISOString() }
        ])
      : Response.json({ id: 5 })
  const subscription = await watch(fetch, "issue.opened", {}, clock)
  expect(await subscription.next()).toMatchObject({ repo, number: 7, title: "Regression" })
  expect(subscription.received()).toHaveLength(1)
  await subscription.close()
})

it("checks the signed-in identity and requires a GitHub login", async () => {
  let user = {}
  const { client } = await connectClient(
    createGitHubServer({ fetch: async () => Response.json(user) })
  )
  const check = (_meta: Record<string, unknown>) =>
    client.request({ method: "codevisor/account/check", params: { _meta } }, anyResult)
  await expect(check({})).rejects.toThrow(/Sign in to GitHub/)
  await expect(check(meta())).rejects.toThrow(/Invalid GitHub user/)
  user = { login: "octocat" }
  expect(await check(meta())).toMatchObject({ identity: "octocat" })
  await client.close()
})

it("guards merges with the reviewed SHA and validates arguments before sending writes", async () => {
  const sent: unknown[] = []
  const { client } = await connectClient(
    createGitHubServer({
      fetch: async (url, init) => {
        sent.push([url, init.method, init.body])
        return new Response(null, { status: 204 })
      }
    })
  )
  const call = (name: string, args: Record<string, unknown>) =>
    client.callTool({ name, arguments: args, _meta: meta() })
  const schema = await call("describe_operation", { operation: "pulls/merge" })
  expect(schema.structuredContent).toMatchObject({
    read: false,
    required: expect.arrayContaining(["sha"])
  })
  const merge = (args: Record<string, unknown>) =>
    call("write_operation", {
      operation: "pulls/merge",
      arguments: { repo, pull_number: 8, ...args }
    })
  for (const invalid of [
    {},
    { sha: "" },
    { sha: "abc", pull_number: "8" },
    { sha: "abc", force: true },
    { sha: "abc", merge_method: "fast-forward" }
  ]) {
    expect((await merge(invalid)).isError).toBe(true)
  }
  expect((await call("get_content", { repo, path: "src/../secrets" })).isError).toBe(true)
  expect((await merge({ sha: "abc" })).structuredContent).toEqual({ success: true })
  expect(sent).toEqual([
    [
      "https://api.github.com/repos/acme/widgets/pulls/8/merge",
      "PUT",
      JSON.stringify({ sha: "abc" })
    ]
  ])
  await client.close()
})

const watch = async (
  fetch: Fetch,
  name: string,
  args: Record<string, unknown>,
  clock = manualClock(Date.parse("2026-10-27T12:00:00Z"))
) => {
  const connected = await connectClient(createGitHubServer({ fetch, clock }))
  const { client, inbox } = connected
  const prepared = await client.request(
    {
      method: "codevisor/events/prepare",
      params: { name, arguments: { repo, ...args }, _meta: meta() }
    },
    anyResult
  )
  const abort = new AbortController()
  const stream = await openStream(
    connected,
    { name, arguments: prepared, _meta: meta() },
    abort.signal
  )
  return {
    clock,
    next: async () =>
      (await inbox.next("notifications/events/event", stream.subscriptionId)).params?.data,
    received: () => inbox.received.filter((n) => n.method === "notifications/events/event"),
    deliver: (ping: Record<string, unknown>, verified = true, account = "a") =>
      client.request(
        {
          method: "codevisor/webhook",
          params: {
            ingress: "github",
            _meta: meta(account),
            request: {
              method: "POST",
              receivedAt: "now",
              headers: verified ? { "x-codevisor-verified-github": "1" } : {},
              body: Buffer.from(JSON.stringify({ id: "delivery", repoId: 5, ...ping })).toString(
                "base64"
              )
            }
          }
        },
        anyResult
      ),
    close: async () => {
      abort.abort()
      await client.close()
    }
  }
}

it("recovers a completed workflow from polling, deduplicates the webhook and reports a rerun", async () => {
  let run = {
    id: 7,
    head_sha: "new",
    name: "Build",
    run_attempt: 1,
    status: "completed",
    conclusion: "failure"
  }
  const fetch: Fetch = async (url) => {
    if (url.includes("/actions/runs?"))
      return Response.json({
        workflow_runs: [
          { ...run, id: 6, head_sha: "old" },
          { ...run, id: 8, status: "in_progress" },
          { ...run, id: 9, status: "queued" },
          run
        ]
      })
    if (url.endsWith("/runs/7")) return Response.json(run)
    return Response.json({ id: 5 })
  }
  const subscription = await watch(fetch, "workflow_run.completed", { headSha: "new" })
  expect(await subscription.next()).toMatchObject({ runId: 7, attempt: 1, conclusion: "failure" })
  const ping = { kind: "workflow_run", runId: 7, action: "completed" }
  await subscription.deliver(ping)
  run = { ...run, run_attempt: 2, conclusion: "success" }
  expect(await subscription.deliver(ping, false)).toMatchObject({ status: 401 })
  await subscription.deliver({ ...ping, repoId: 6 })
  expect(subscription.received()).toHaveLength(1)
  await subscription.deliver(ping)
  expect(await subscription.next()).toMatchObject({ runId: 7, attempt: 2, conclusion: "success" })
  expect(subscription.received()).toHaveLength(2)
  await subscription.close()
})

it("ignores historical workflow activity until a new run starts", async () => {
  const run = { id: 3, status: "in_progress", updated_at: "2020-01-01T00:00:00Z" }
  const fetch: Fetch = async (url) =>
    url.includes("/actions/runs?")
      ? Response.json({
          workflow_runs: [run, { ...run, id: 4, updated_at: "2026-10-27T12:00:01Z" }]
        })
      : Response.json({ id: 5 })
  const subscription = await watch(fetch, "workflow_run.started", {})
  expect(await subscription.next()).toMatchObject({ runId: 4, status: "in_progress" })
  await subscription.close()
})

it.each<[string, Record<string, unknown>, string]>([
  ["ci_result", { state: "CLOSED" }, "closed"],
  [
    "ci_passed",
    { statusCheckRollup: { contexts: { nodes: [{ context: "lint", state: "SUCCESS" }] } } },
    "passed"
  ],
  [
    "ci_failed",
    {
      statusCheckRollup: {
        contexts: {
          nodes: [
            { name: "build", conclusion: "TIMED_OUT" },
            { name: "test", status: "QUEUED" }
          ]
        }
      }
    },
    "failed"
  ],
  [
    "ci_completed",
    { statusCheckRollup: { contexts: { nodes: [{ name: "build", conclusion: "CANCELLED" }] } } },
    "cancelled"
  ],
  ["approved", { reviewDecision: "APPROVED" }, "approved"],
  ["conflicted", { mergeable: "CONFLICTING" }, "conflicted"],
  ["mergeable", { mergeable: "MERGEABLE", mergeStateStatus: "CLEAN" }, "mergeable"],
  ["stale", { updatedAt: "2026-10-20T12:00:00Z" }, "stale"]
])("follows the newest PR revision until %s becomes true", async (topic, changes, result) => {
  let pull = {
    state: "OPEN",
    headRefOid: "old",
    baseRefName: "main",
    updatedAt: "2026-10-27T12:00:00Z"
  }
  const fetch: Fetch = async (url) => {
    if (url.endsWith("/graphql"))
      return Response.json({ data: { repository: { pullRequest: pull } } })
    if (url.includes("/rules/")) return Response.json([])
    return Response.json({ id: 5 })
  }
  const subscription = await watch(fetch, "pull_request." + topic, { number: 3 })
  const ping = { kind: "pull_request", number: 3 }
  await subscription.deliver(ping)
  pull = { ...pull, ...changes, headRefOid: "latest" }
  await subscription.deliver({ ...ping, number: 4 })
  expect(subscription.received()).toHaveLength(0)
  subscription.clock.advance(60000)
  expect(await subscription.next()).toMatchObject({ number: 3, headSha: "latest", result })
  await subscription.close()
})
