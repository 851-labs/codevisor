import { anyResult } from "@codevisor/plugin-kit/test-support"
import type { Notification } from "@modelcontextprotocol/server"
import { describe, expect, it, vi } from "vitest"

import type { SentryFeeds } from "./sentry-feeds.js"
import { createdOccurrences, type OrganizationView } from "./sentry-occurrences.js"
import { pollIntervalMs } from "./sentry-poll.js"
import { sentryPollingPlugin } from "./sentry-server.js"
import {
  accountFor,
  activity,
  type ConnectedSentry,
  connectSentry,
  fakeIssue,
  me,
  myTeam,
  openSentryStream,
  sam,
  sentryToken,
  start
} from "./sentry-test-support.js"

const eventsOf = (notifications: ReadonlyArray<Notification>) =>
  notifications
    .filter((notification) => notification.method === "notifications/events/event")
    .map((notification) => notification.params)

const delivered = (connected: ConnectedSentry, subscriptionId: unknown) =>
  eventsOf(connected.inbox.forSubscription(subscriptionId))

const pollOnce = async (connected: ConnectedSentry, searches: number) => {
  const before = connected.sentry.searches.length
  connected.clock.advance(pollIntervalMs)
  await vi.waitFor(() =>
    expect(connected.sentry.searches.length).toBeGreaterThanOrEqual(before + searches)
  )
}

const newIssue = (_api: unknown, view: OrganizationView) =>
  Promise.resolve(createdOccurrences(view, fakeIssue()))

const at = (offsetMs: number) => new Date(start + offsetMs).toISOString()

const acmePayload = { id: "101", slug: "acme", name: "Acme" }

describe("sentry events", () => {
  it("declares the four polled issue events and no webhook ingress", async () => {
    const { client } = await connectSentry()

    const listed = await client.request({ method: "events/list" }, anyResult)

    expect(client.getServerCapabilities()?.extensions).not.toHaveProperty("dev.codevisor/webhooks")
    expect(listed.events).toMatchObject(
      ["issue.created", "issue.regressed", "issue.escalating", "issue.assigned"].map((name) => ({
        name,
        delivery: ["push"],
        payloadSchema: { type: "object" }
      }))
    )
  })

  it("delivers by push only", async () => {
    const { client } = await connectSentry()

    const polled = client.request(
      { method: "events/poll", params: { name: "issue.created", arguments: {}, cursor: null } },
      anyResult
    )

    await expect(polled).rejects.toMatchObject({ code: -32026 })
  })

  it("opens a stream only with an account Sentry accepts", async () => {
    const { client } = await connectSentry()
    const stream = (meta: Record<string, unknown>) =>
      client.request(
        {
          method: "events/stream",
          params: { name: "issue.created", arguments: {}, cursor: null, _meta: meta }
        },
        anyResult
      )

    await expect(stream({})).rejects.toMatchObject({ code: -32024 })
    await expect(stream(accountFor("sntryu_revoked"))).rejects.toMatchObject({ code: -32024 })
  })

  it("polls every organization for new issues", async () => {
    const connected = await connectSentry()
    const created = await openSentryStream(connected, "issue.created")
    connected.sentry.issues.set("4242", fakeIssue())

    await pollOnce(connected, 2)

    await vi.waitFor(() =>
      expect(delivered(connected, created.subscriptionId)).toMatchObject([
        {
          eventId: "issue.created:4242",
          name: "issue.created",
          timestamp: at(60_000),
          data: {
            organization: acmePayload,
            issue: {
              id: "4242",
              shortId: "WEB-1Z",
              culprit: "app/checkout.ts in submitOrder",
              url: "https://acme.sentry.io/issues/4242/",
              project: { slug: "web" },
              count: 3,
              assignee: null
            }
          }
        }
      ])
    )
    expect(connected.sentry.searches).toEqual([
      "acme firstSeen:>2026-11-25T11:58:00",
      "globex firstSeen:>2026-11-25T11:58:00"
    ])
  })

  it("polls regressions and assignments, reading only the issues that changed", async () => {
    const connected = await connectSentry()
    connected.sentry.issues.set(
      "1",
      fakeIssue({
        id: "1",
        substatus: "regressed",
        activity: [activity({ id: "500", type: "set_regression", dateCreated: at(-3_600_000) })]
      })
    )
    const regressed = await openSentryStream(connected, "issue.regressed")
    const assigned = await openSentryStream(connected, "issue.assigned")
    await pollOnce(connected, 4)
    connected.sentry.issues.set(
      "2",
      fakeIssue({
        id: "2",
        substatus: "regressed",
        lastSeen: at(45_000),
        activity: [
          activity({
            id: "501",
            type: "set_regression",
            dateCreated: at(40_000),
            data: { version: "web@1.4.2" }
          })
        ]
      })
    )
    connected.sentry.issues.set(
      "3",
      fakeIssue({
        id: "3",
        assignedTo: { type: "team", id: myTeam.id, name: "Web" },
        activity: [
          activity({
            id: "502",
            type: "assigned",
            user: sam,
            data: { assignee: myTeam.id, assigneeType: "team" }
          })
        ]
      })
    )

    await pollOnce(connected, 4)
    await vi.waitFor(() => expect(delivered(connected, assigned.subscriptionId)).toHaveLength(1))
    await pollOnce(connected, 4)

    expect(delivered(connected, regressed.subscriptionId)).toMatchObject([
      {
        eventId: "issue.regressed:501",
        data: { organization: acmePayload, issue: { id: "2" }, release: "web@1.4.2" }
      }
    ])
    expect(delivered(connected, assigned.subscriptionId)).toMatchObject([
      {
        eventId: "issue.assigned:502",
        data: {
          issue: { id: "3", assignee: { type: "team", id: myTeam.id, name: "Web" } },
          assignee: { type: "team", id: myTeam.id, name: "Web" },
          toMe: false,
          toMyTeam: true,
          byMe: false
        }
      }
    ])
    expect(connected.sentry.detailReads.toSorted()).toEqual(["2", "3"])
  })

  it("polls escalations, skipping issues deleted before their details were read, and assignments to me with who made them", async () => {
    const connected = await connectSentry()
    const escalating = await openSentryStream(connected, "issue.escalating")
    const assigned = await openSentryStream(connected, "issue.assigned")
    await pollOnce(connected, 4)
    connected.sentry.issues.set(
      "5",
      fakeIssue({
        id: "5",
        culprit: null,
        substatus: "escalating",
        lastSeen: at(45_000),
        activity: [activity({ id: "701", type: "set_escalating", dateCreated: at(40_000) })]
      })
    )
    connected.sentry.issues.set(
      "8",
      fakeIssue({ id: "8", substatus: "escalating", lastSeen: at(45_000) })
    )
    connected.sentry.deleted.add("8")
    connected.sentry.issues.set(
      "6",
      fakeIssue({
        id: "6",
        assignedTo: { type: "user", id: me.id, name: "Dana" },
        activity: [
          activity({
            id: "702",
            type: "assigned",
            user: me,
            data: { assignee: me.id, assigneeType: "user" }
          })
        ]
      })
    )

    await pollOnce(connected, 4)

    await vi.waitFor(() =>
      expect(delivered(connected, escalating.subscriptionId)).toMatchObject([
        { eventId: "issue.escalating:701", data: { issue: { id: "5", culprit: "" } } }
      ])
    )
    expect(connected.sentry.detailReads).toContain("8")
    await vi.waitFor(() =>
      expect(delivered(connected, assigned.subscriptionId)).toMatchObject([
        {
          eventId: "issue.assigned:702",
          data: {
            assignee: { type: "user", id: me.id, name: "Dana" },
            toMe: true,
            toMyTeam: false,
            byMe: true
          }
        }
      ])
    )
  })
})

describe("sentry plugin extensions", () => {
  it("deliver occurrences only to the account's open streams, in organizations it belongs to", async () => {
    let feeds: SentryFeeds | undefined
    const connected = await connectSentry({
      ...sentryPollingPlugin,
      register: (_server, opened) => {
        feeds = opened
      }
    })
    const created = await openSentryStream(connected, "issue.created")
    const dana = { id: "acct-1", accessToken: sentryToken }

    const accepted = await Promise.all([
      feeds?.deliver(dana, "101", newIssue),
      feeds?.deliver(dana, "999", newIssue),
      feeds?.deliver({ id: "acct-2", accessToken: sentryToken }, "101", newIssue)
    ])

    expect(accepted).toEqual([1, 0, 0])
    expect(delivered(connected, created.subscriptionId)).toMatchObject([
      { eventId: "issue.created:4242", data: { organization: acmePayload } }
    ])
  })
})

const check = (connected: ConnectedSentry, meta: Record<string, unknown>) =>
  connected.client.request(
    { method: "codevisor/account/check", params: { _meta: meta } },
    anyResult
  )

describe("sentry account check", () => {
  it("names the account by email without routing it to any webhook", async () => {
    const connected = await connectSentry()

    await expect(check(connected, accountFor())).resolves.toEqual({ identity: me.email })
    await expect(check(connected, {})).resolves.toEqual({})
    await expect(check(connected, accountFor("sntryu_revoked"))).rejects.toMatchObject({
      code: -32602
    })
  })
})
