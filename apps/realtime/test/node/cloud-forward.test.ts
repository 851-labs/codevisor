import { describe, expect, it } from "vitest"

import { CloudBreaker } from "../../src/cloud-breaker.js"
import { forwardToCloud, headerTimeoutMs, type ForwardLog } from "../../src/cloud-forward.js"

const env = { FORWARD_UNMATCHED_TO: "https://codevisor-cloud.fly.dev", FORWARD_SECRET: "s3cret" }

type Answer = (request: Request, signal: AbortSignal) => Promise<Response>

const redirect: Answer = async () =>
  new Response("ok", { status: 302, headers: { location: "/next", "set-cookie": "a=1" } })

const hang: Answer = (_request, signal) =>
  new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason)))

const refuse: Answer = async () => {
  throw new TypeError("connection refused")
}

const forwarder = (answers: ReadonlyArray<Answer>, breaker = new CloudBreaker()) => {
  const sent: Request[] = []
  const logs: ForwardLog[] = []
  let clock = 1_000
  const forward = (incoming: Request) =>
    forwardToCloud(incoming, env, {
      place: { country: "DE", continent: "EU", latitude: "52.5", longitude: 13.4 },
      fetch: async (request, signal) => {
        const answer = answers[Math.min(sent.length, answers.length - 1)]!
        sent.push(request)
        clock += 37
        return answer(request, signal)
      },
      now: () => clock,
      log: (entry) => logs.push(entry),
      breaker,
      timeoutMs: () => 20
    })
  return { forward, sent, logs, advance: (ms: number) => void (clock += ms) }
}

const get = (path: string, headers: Record<string, string> = {}) =>
  new Request(`https://cloud.codevisor.dev${path}`, { headers })

describe("forwarding cloud paths from cloud.codevisor.dev to Fly", () => {
  it("sends the client's address and place with the secret, and drops anything a client could forge", async () => {
    const { forward, sent } = forwarder([redirect])
    await forward(
      new Request("https://cloud.codevisor.dev/api/auth/sign-in/social?x=1", {
        method: "POST",
        headers: {
          "cf-connecting-ip": "1.2.3.4",
          "cf-ray": "abc",
          "x-codevisor-forward": "forged",
          "x-codevisor-client-ip": "6.6.6.6",
          "x-codevisor-edge": "zone-secret",
          cookie: "session=1",
          "content-type": "application/json"
        },
        body: JSON.stringify({ provider: "github" })
      })
    )

    expect(sent[0]!.url).toBe("https://codevisor-cloud.fly.dev/api/auth/sign-in/social?x=1")
    expect(await sent[0]!.text()).toBe('{"provider":"github"}')
    expect(Object.fromEntries(sent[0]!.headers)).toEqual({
      "content-type": "application/json",
      cookie: "session=1",
      "x-forwarded-host": "cloud.codevisor.dev",
      "x-forwarded-proto": "https",
      "x-codevisor-forward": "s3cret",
      "x-codevisor-client-ip": "1.2.3.4",
      "x-codevisor-client-country": "DE",
      "x-codevisor-client-continent": "EU",
      "x-codevisor-client-latitude": "52.5",
      "x-codevisor-client-longitude": "13.4"
    })
  })

  it("passes redirects and cookies through untouched, and times the hop", async () => {
    const { forward, logs } = forwarder([redirect])
    const response = await forward(get("/api/auth/callback/github?code=c"))

    expect(response.status).toBe(302)
    expect(response.headers.get("location")).toBe("/next")
    expect(response.headers.get("set-cookie")).toBe("a=1")
    expect(response.headers.get("server-timing")).toBe("cloud-forward;dur=37")
    expect(logs).toEqual([
      { event: "cloud_forward", method: "GET", status: 302, ms: 37, outcome: "ok", attempts: 1 }
    ])
  })

  it("answers a retryable 503 at once when Fly doesn't send headers in time", async () => {
    const { forward, sent, logs } = forwarder([hang])
    const response = await forward(get("/api/machines"))

    expect(response.status).toBe(503)
    expect(response.headers.get("retry-after")).toBe("5")
    expect(await response.json()).toEqual({
      error: "Codevisor Cloud is temporarily unavailable. Try again in a moment.",
      code: "cloud_unavailable",
      retryable: true
    })
    expect(sent).toHaveLength(1)
    expect(logs[0]).toMatchObject({ status: 503, outcome: "timeout", attempts: 1 })
  })

  it("retries a GET once when the connection fails, but never a POST", async () => {
    const recovered = forwarder([refuse, redirect])
    expect((await recovered.forward(get("/api/machines"))).status).toBe(302)
    expect(recovered.logs[0]).toMatchObject({ outcome: "ok", attempts: 2 })

    const posted = forwarder([refuse, redirect])
    const response = await posted.forward(
      new Request("https://cloud.codevisor.dev/api/machines", { method: "POST", body: "{}" })
    )
    expect(response.status).toBe(503)
    expect(await response.json()).toMatchObject({ retryable: false })
    expect(posted.sent).toHaveLength(1)
  })

  it("shows browsers a page that tries again by itself", async () => {
    const { forward } = forwarder([refuse])
    const response = await forward(get("/login", { accept: "text/html,application/xhtml+xml" }))

    expect(response.status).toBe(503)
    expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8")
    expect(await response.text()).toContain('<meta http-equiv="refresh" content="5">')
  })

  it("stops sending to Fly for a while after a failure, letting one request a second through", async () => {
    const breaker = new CloudBreaker()
    const { forward, sent, logs, advance } = forwarder([hang, hang, redirect], breaker)

    expect((await forward(get("/a"))).status).toBe(503)
    expect((await forward(get("/b"))).status).toBe(503)
    expect(sent).toHaveLength(1)
    expect(logs[1]).toMatchObject({ outcome: "breaker", attempts: 0, ms: 0 })

    advance(1_000)
    expect((await forward(get("/c"))).status).toBe(503)
    expect(sent).toHaveLength(2)

    advance(1_000)
    expect((await forward(get("/d"))).status).toBe(302)
    expect((await forward(get("/e"))).status).toBe(302)
    expect(sent).toHaveLength(4)
  })

  it("allows sandbox long polls to finish and keeps the normal deadline on interactive requests", () => {
    expect(headerTimeoutMs("/api/auth/callback/apple")).toBe(15_000)
    expect(headerTimeoutMs("/api/sandboxes/box-1/wait")).toBeGreaterThan(50_000)
    expect(headerTimeoutMs("/api/sandboxes/box-1/wait")).toBeLessThan(60_000)
    expect(headerTimeoutMs("/api/sandboxes/box-1")).toBe(3_000)
    expect(headerTimeoutMs("/api/machines")).toBe(3_000)
    expect(headerTimeoutMs("/api/machine/ios-releases/build/1")).toBe(65_000)
    expect(headerTimeoutMs("/api/machine/ios-releases")).toBe(3_000)
  })
})
