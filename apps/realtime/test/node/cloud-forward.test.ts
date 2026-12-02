import { describe, expect, it } from "vitest"

import { forwardToCloud, type ForwardLog } from "../../src/cloud-forward.js"

const env = { FORWARD_UNMATCHED_TO: "https://codevisor-cloud.fly.dev", FORWARD_SECRET: "s3cret" }

const forward = async (
  incoming: Request,
  answer: (request: Request) => Promise<Response> = async () =>
    new Response("ok", { status: 302, headers: { location: "/next", "set-cookie": "a=1" } })
) => {
  const sent: Request[] = []
  const logs: ForwardLog[] = []
  let clock = 1_000
  const response = await forwardToCloud(incoming, env, {
    place: { country: "DE", continent: "EU", latitude: "52.5", longitude: 13.4 },
    fetch: async (request) => {
      sent.push(request)
      clock += 37
      return answer(request)
    },
    now: () => clock,
    log: (entry) => logs.push(entry)
  })
  return { response, sent: sent[0]!, logs }
}

describe("forwarding cloud paths from cloud.codevisor.dev to Fly", () => {
  it("sends the client's address and place with the secret, and drops anything a client could forge", async () => {
    const { sent } = await forward(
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

    expect(sent.url).toBe("https://codevisor-cloud.fly.dev/api/auth/sign-in/social?x=1")
    expect(sent.method).toBe("POST")
    expect(await sent.text()).toBe('{"provider":"github"}')
    expect(Object.fromEntries(sent.headers)).toEqual({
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
    const { response, logs } = await forward(
      new Request("https://cloud.codevisor.dev/api/auth/callback/github?code=c")
    )

    expect(response.status).toBe(302)
    expect(response.headers.get("location")).toBe("/next")
    expect(response.headers.get("set-cookie")).toBe("a=1")
    expect(response.headers.get("server-timing")).toBe("cloud-forward;dur=37")
    expect(logs).toEqual([{ event: "cloud_forward", method: "GET", status: 302, ms: 37 }])
  })

  it("answers 502 when Fly can't be reached", async () => {
    const { response, logs } = await forward(
      new Request("https://cloud.codevisor.dev/api/machines"),
      async () => {
        throw new TypeError("connection refused")
      }
    )

    expect(response.status).toBe(502)
    expect(await response.json()).toEqual({ error: "cloud unavailable" })
    expect(logs[0]?.status).toBe(502)
  })
})
