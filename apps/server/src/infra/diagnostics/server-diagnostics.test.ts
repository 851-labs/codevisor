import { describe, expect, it } from "vitest"

import type { TelemetrySettings } from "../telemetry/telemetry-settings.js"
import type { SentryEvent } from "./sentry-event.js"
import { makeServerDiagnostics } from "./server-diagnostics.js"

const settings = (overrides: Partial<TelemetrySettings> = {}): TelemetrySettings => ({
  enabled: async () => true,
  enabledFlags: async () => new Set(["sentryIntegrationPlugin", "developerMode"]),
  updateChannel: async () => "alpha",
  ...overrides
})

const diagnostics = (
  options: { settings?: TelemetrySettings; send?: () => Promise<void> } = {}
) => {
  const sent: SentryEvent[] = []
  let clock = 1_000_000
  const reporter = makeServerDiagnostics({
    settings: options.settings ?? settings(),
    environment: {
      release: "codevisor-server@1.2.3",
      environment: "production",
      tags: { os: "darwin" }
    },
    send:
      options.send ??
      (async (event) => {
        sent.push(event)
      }),
    now: () => clock
  })
  return {
    reporter,
    sent,
    advance: (ms: number) => {
      clock += ms
    }
  }
}

const tenMinutes = 10 * 60_000

describe("makeServerDiagnostics", () => {
  it("sends nothing until crash reports are turned on", async () => {
    const off = diagnostics({ settings: settings({ enabled: async () => false }) })
    await off.reporter.capture(new Error("boom"), { component: "http" })
    expect(off.sent).toEqual([])
  })

  it("sends an exception in our own words, tagged with every enabled flag and the update channel", async () => {
    const on = diagnostics()
    const cause = new Error("ENOENT: open /Users/someone/acme/app.ts failed", {
      cause: new TypeError("token=hunter2 timed out")
    })

    await on.reporter.capture(cause, { component: "http", tags: { route: "GET /v1/sessions" } })

    const [event] = on.sent
    expect(event?.release).toBe("codevisor-server@1.2.3")
    expect(event?.tags).toEqual({
      os: "darwin",
      route: "GET /v1/sessions",
      component: "http",
      update_channel: "alpha",
      feature_flags: "developerMode,sentryIntegrationPlugin",
      flag_developerMode: "true",
      flag_sentryIntegrationPlugin: "true"
    })
    expect(event?.exception.values.map(({ type, value }) => ({ type, value }))).toEqual([
      { type: "TypeError", value: "timed out" },
      { type: "Error", value: "ENOENT" }
    ])
    expect(event?.exception.values[1]?.stacktrace?.frames.at(-1)).toMatchObject({
      filename: expect.stringMatching(
        /^apps\/server\/src\/infra\/diagnostics\/server-diagnostics\.test\.ts$/
      ),
      in_app: true
    })
    expect(event?.fingerprint).toEqual(["{{ default }}", "http"])
  })

  it("includes the underlying fault from nested workspace cleanup errors", async () => {
    const on = diagnostics()
    const failure = new Error("EPIPE: close /Users/someone/acme/app.ts failed")
    const session = new AggregateError([failure], "Session cleanup failed")
    await on.reporter.capture(new AggregateError([session], "Workspace process cleanup failed"), {
      component: "http"
    })
    expect(on.sent[0]?.exception.values.map((item) => item.value)).toEqual([
      "EPIPE",
      "other",
      "other"
    ])
  })

  it("groups by our own words when asked and reports non-errors by them", async () => {
    const on = diagnostics()
    await on.reporter.capture("Maren: socket hang up", { component: "turn", groupBy: "words" })
    expect(on.sent[0]?.fingerprint).toEqual(["turn", "socket hang up"])
    expect(on.sent[0]?.exception.values).toEqual([{ type: "NonError", value: "socket hang up" }])
  })

  it("keeps identical faults from separate database operations visible", async () => {
    const on = diagnostics()
    for (const operation of ["createSession", "createSession", "appendEvent"]) {
      await on.reporter.capture(new Error("database is locked"), {
        component: "http",
        groupBy: "operation",
        tags: { operation }
      })
    }

    expect(on.sent.map((event) => event.fingerprint)).toEqual([
      ["http", "database:createSession"],
      ["http", "database:appendEvent"]
    ])
  })

  it("lets nothing of a chat, a person, or a machine through", async () => {
    const on = diagnostics()
    const nested = new Error("Tell nobody that we sell in March")
    nested.name = "MarenLindqvistError"
    const cause = new Error(
      `API Error: 529 Merger with Norrland Bank\n    at maren (/home/maren/plan for the board.ts:1:1)`,
      { cause: nested }
    )
    nested.stack = `${nested.stack}\n    at merger (/Users/maren/apps/norrland/plan.js:3:4)`

    await on.reporter.capture(cause, {
      component: "turn",
      groupBy: "words",
      tags: {
        harness_id: "maren-agent",
        stop_kind: "Norrland",
        origin: "maren",
        route: "GET /v1/projects/norrland-merger",
        os_version: "6.8.0-marens-laptop",
        maren: "hunter2"
      }
    })

    const [event] = on.sent
    expect(JSON.stringify(event)).not.toMatch(/maren|norrland|merger|march|hunter2|board/i)
    expect(event?.tags).toMatchObject({
      harness_id: "custom",
      stop_kind: "other",
      origin: "other",
      route: "GET /v1/projects/:id",
      os_version: "6.8.0"
    })
    expect(event?.fingerprint).toEqual(["turn", "HTTP 529"])
    expect(event?.sdk.settings).toEqual({ infer_ip: "never" })
    expect(event?.user).toEqual({ geo: { region: "not recorded" } })
  })

  it("keeps the fixed sentence of a report and the errors under it", async () => {
    const on = diagnostics()
    await on.reporter.capture(new Error("anything"), {
      component: "runner-events",
      sentence: "Skipped an event of a chat that no longer exists"
    })
    expect(on.sent[0]?.exception.values.map(({ value }) => value)).toEqual([
      "Skipped an event of a chat that no longer exists"
    ])
  })

  it("reports each distinct failure once per window and caps the window's total", async () => {
    const on = diagnostics()
    await on.reporter.capture(new Error("same"), { component: "http" })
    await on.reporter.capture(new Error("same"), { component: "http" })
    for (let index = 0; index < 30; index += 1) {
      await on.reporter.capture(new Error(`distinct ${index}`), { component: "http" })
    }
    expect(on.sent).toHaveLength(20)

    on.advance(tenMinutes)
    await on.reporter.capture(new Error("same"), { component: "http" })
    expect(on.sent).toHaveLength(21)
  })

  it("never throws when sending fails", async () => {
    const failing = diagnostics({
      send: async () => {
        throw new Error("offline")
      }
    })
    await expect(failing.reporter.capture(new Error("boom"), { component: "http" })).resolves.toBe(
      undefined
    )
  })
})
