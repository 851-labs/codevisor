import { anyResult } from "@codevisor/plugin-kit/test-support"
import { pollIntervalMs } from "@codevisor/plugin-sentry/sentry-poll"
import {
  accountFor,
  activity,
  type ConnectedSentry,
  connectSentry,
  fakeIssue,
  me,
  openSentryStream,
  sam,
  start
} from "@codevisor/plugin-sentry/sentry-test-support"
import type { Notification } from "@modelcontextprotocol/server"
import { describe, expect, it, vi } from "vitest"

import { maxCommentChars } from "./sentry-integration-occurrences.js"
import { sentryIntegrationPlugin } from "./sentry-integration-server.js"

const connectIntegration = () => connectSentry(sentryIntegrationPlugin)

const eventsOf = (notifications: ReadonlyArray<Notification>) =>
  notifications
    .filter((notification) => notification.method === "notifications/events/event")
    .map((notification) => notification.params)

const delivered = (connected: ConnectedSentry, subscriptionId: unknown) =>
  eventsOf(connected.inbox.forSubscription(subscriptionId))

const at = (offsetMs: number) => new Date(start + offsetMs).toISOString()

describe("sentry integration events", () => {
  it("declares the polled issue events, comments and alerts, and a routed Sentry webhook ingress", async () => {
    const { client } = await connectIntegration()

    const listed = await client.request({ method: "events/list" }, anyResult)

    expect(client.getServerVersion()?.name).toBe("sentry-integration")
    expect(client.getServerCapabilities()?.extensions).toMatchObject({
      "dev.codevisor/webhooks": { ingress: [{ name: "sentry", route: "sentry" }] }
    })
    expect(listed.events).toMatchObject(
      [
        "issue.created",
        "issue.regressed",
        "issue.escalating",
        "issue.assigned",
        "comment.created",
        "alert.fired"
      ].map((name) => ({ name, delivery: ["push"], payloadSchema: { type: "object" } }))
    )
  })

  it("still polls organizations that haven't installed the integration", async () => {
    const connected = await connectIntegration()
    const created = await openSentryStream(connected, "issue.created")
    connected.sentry.issues.set("4242", fakeIssue())

    connected.clock.advance(pollIntervalMs)

    await vi.waitFor(() =>
      expect(delivered(connected, created.subscriptionId)).toMatchObject([
        { eventId: "issue.created:4242", name: "issue.created" }
      ])
    )
  })
})

const receive = (connected: ConnectedSentry, fields: Record<string, unknown>, ingress?: string) =>
  receiveBody(connected, pingBody(fields), ingress)

const receiveBody = (
  connected: ConnectedSentry,
  body: string,
  ingress = "sentry",
  meta = accountFor()
) =>
  connected.client.request(
    {
      method: "codevisor/webhook",
      params: {
        ingress,
        request: {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: Buffer.from(body).toString("base64"),
          receivedAt: at(5_000)
        },
        _meta: meta
      }
    },
    anyResult
  )

const pingBody = (fields: Record<string, unknown>) =>
  JSON.stringify({ organizationId: "101", timestamp: at(5_000), ...fields })

describe("sentry webhooks", () => {
  it("turns relayed issue changes into events at once", async () => {
    const connected = await connectIntegration()
    connected.sentry.issues.set(
      "4242",
      fakeIssue({
        substatus: "escalating",
        assignedTo: { type: "user", id: me.id, name: "Dana" },
        activity: [
          activity({ id: "600", type: "set_regression" }),
          activity({ id: "601", type: "set_escalating" }),
          activity({ id: "602", type: "assigned", data: { assignee: me.id, assigneeType: "user" } })
        ]
      })
    )
    const streams = await Promise.all(
      ["issue.created", "issue.regressed", "issue.escalating", "issue.assigned"].map((name) =>
        openSentryStream(connected, name)
      )
    )

    const outcomes = await Promise.all([
      receive(connected, { resource: "issue", action: "created", issueId: "4242" }),
      receive(connected, {
        resource: "issue",
        action: "unresolved",
        issueId: "4242",
        substatus: "regressed"
      }),
      receive(connected, {
        resource: "issue",
        action: "unresolved",
        issueId: "4242",
        substatus: "escalating"
      }),
      receive(connected, { resource: "issue", action: "assigned", issueId: "4242" })
    ])

    expect(outcomes).toEqual(Array.from({ length: 4 }, () => ({ accepted: 1, status: 200 })))
    expect(
      streams.map((stream) => delivered(connected, stream.subscriptionId)[0]?.eventId)
    ).toEqual([
      "issue.created:4242",
      "issue.regressed:600",
      "issue.escalating:601",
      "issue.assigned:602"
    ])
    expect(delivered(connected, streams[3]?.subscriptionId)[0]?.data).toMatchObject({
      toMe: true,
      toMyTeam: false,
      byMe: false
    })
  })

  it("delivers comments and alerts, which only the integration sends", async () => {
    const connected = await connectIntegration()
    connected.sentry.issues.set(
      "4242",
      fakeIssue({
        activity: [activity({ id: "77", type: "note", user: me, data: { text: "On it" } })]
      })
    )
    const comments = await openSentryStream(connected, "comment.created")
    const alerts = await openSentryStream(connected, "alert.fired")

    await receive(connected, {
      resource: "comment",
      action: "created",
      issueId: "4242",
      commentId: "77"
    })
    await receive(connected, {
      resource: "event_alert",
      action: "triggered",
      issueId: "4242",
      eventId: "abc",
      alert: { rule: "Checkout errors", status: "triggered" }
    })
    await receive(connected, {
      resource: "metric_alert",
      action: "critical",
      alert: { rule: "Too many errors", status: "critical", incidentId: "17" }
    })

    expect(delivered(connected, comments.subscriptionId)).toMatchObject([
      {
        eventId: "comment.created:77",
        data: {
          comment: { id: "77", text: "On it" },
          author: { id: me.id, email: me.email },
          byMe: true
        }
      }
    ])
    expect(delivered(connected, alerts.subscriptionId)).toMatchObject([
      {
        eventId: "alert.fired:issue:abc:Checkout errors",
        data: {
          alert: { kind: "issue", rule: "Checkout errors", status: "triggered" },
          issue: { id: "4242" }
        }
      },
      {
        eventId: "alert.fired:metric:17:critical",
        data: { alert: { kind: "metric", rule: "Too many errors" }, issue: null }
      }
    ])
  })

  it("ignores pings for other organizations, other people's assignments and bad bodies", async () => {
    const connected = await connectIntegration()
    connected.sentry.issues.set(
      "4242",
      fakeIssue({
        activity: [activity({ type: "assigned", data: { assignee: sam.id, assigneeType: "user" } })]
      })
    )
    const notStreaming = await receive(connected, {
      resource: "issue",
      action: "created",
      issueId: "4242"
    })
    await openSentryStream(connected, "issue.assigned")

    const outcomes = await Promise.all([
      receive(connected, {
        resource: "issue",
        action: "created",
        organizationId: "999",
        issueId: "4242"
      }),
      receive(connected, { resource: "issue", action: "assigned", issueId: "4242" }),
      receive(connected, { resource: "issue", action: "created", issueId: "404" }),
      receive(connected, { resource: "issue", action: "created", issueId: "4242" }, "other"),
      receive(connected, { resource: "nope" }),
      receiveBody(connected, "not json")
    ])

    expect([notStreaming, ...outcomes]).toEqual([
      { accepted: 0, status: 200 },
      { accepted: 0, status: 200 },
      { accepted: 0, status: 200 },
      { accepted: 0, status: 200 },
      { accepted: 0, status: 404 },
      { accepted: 0, status: 400 },
      { accepted: 0, status: 400 }
    ])
  })

  it("answers 502 when Sentry refuses to read the issue a ping names", async () => {
    const connected = await connectIntegration()
    connected.sentry.issues.set("4242", fakeIssue())
    await openSentryStream(connected, "issue.created")

    const outcome = await receiveBody(
      connected,
      pingBody({ resource: "issue", action: "created", issueId: "4242" }),
      "sentry",
      accountFor("sntryu_revoked")
    )

    expect(outcome).toEqual({ accepted: 0, status: 502 })
  })

  it("clips long comments and leaves the author null when Sentry has no user for it", async () => {
    const connected = await connectIntegration()
    connected.sentry.issues.set(
      "4242",
      fakeIssue({
        activity: [
          activity({ id: "78", type: "note", user: null, data: { text: "x".repeat(5_000) } })
        ]
      })
    )
    const comments = await openSentryStream(connected, "comment.created")

    await receive(connected, {
      resource: "comment",
      action: "created",
      issueId: "4242",
      commentId: "78"
    })

    expect(delivered(connected, comments.subscriptionId)).toMatchObject([
      {
        eventId: "comment.created:78",
        data: { comment: { text: `${"x".repeat(maxCommentChars)}…` }, author: null, byMe: false }
      }
    ])
  })
})

const check = (connected: ConnectedSentry, meta: Record<string, unknown>) =>
  connected.client.request(
    { method: "codevisor/account/check", params: { _meta: meta } },
    anyResult
  )

describe("sentry integration account check", () => {
  it("names the account by email and routes it by every organization it belongs to", async () => {
    const connected = await connectIntegration()

    await expect(check(connected, accountFor())).resolves.toEqual({
      identity: me.email,
      routeKeys: ["101", "202"]
    })
    await expect(check(connected, accountFor("sntryu_revoked"))).rejects.toMatchObject({
      code: -32602
    })
  })
})
