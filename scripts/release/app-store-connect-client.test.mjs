import assert from "node:assert/strict"
import { createPublicKey, verify } from "node:crypto"
import test from "node:test"

import {
  AppStoreConnectError,
  appStoreClient,
  appStoreToken,
  findApp,
  waitForBuild
} from "./app-store-connect.mjs"
import { credentials, fakeClock } from "./testflight-test-support.mjs"

const decode = (value) => JSON.parse(Buffer.from(value, "base64url"))

test("API authentication creates an ES256 token with Apple's audience and a bounded lifetime", () => {
  const token = appStoreToken(credentials, 1_700_000_000_000)
  const [header, payload, signature] = token.split(".")
  assert.deepEqual(decode(header), { alg: "ES256", kid: "EXAMPLEKEY", typ: "JWT" })
  assert.deepEqual(decode(payload), {
    iss: "example-issuer",
    iat: 1_700_000_000,
    exp: 1_700_001_200,
    aud: "appstoreconnect-v1"
  })
  assert.equal(
    verify(
      "sha256",
      Buffer.from(`${header}.${payload}`),
      {
        key: createPublicKey(credentials.privateKey),
        dsaEncoding: "ieee-p1363"
      },
      Buffer.from(signature, "base64url")
    ),
    true
  )
})

test("app preflight queries the exact bundle and exposes authorization failures", async () => {
  const client = appStoreClient(credentials, {
    now: () => 1_700_000_000_000,
    fetchImplementation: async (url, options) => {
      assert.equal(url.origin, "https://api.appstoreconnect.apple.com")
      assert.equal(url.searchParams.get("filter[bundleId]"), "com.example.app")
      assert.match(options.headers.Authorization, /^Bearer /)
      return new Response("API key lacks access", { status: 403 })
    }
  })
  await assert.rejects(findApp(client, "com.example.app"), /403.*API key lacks access/)
  await assert.rejects(
    findApp(async () => ({ data: [] }), "com.example.app"),
    /team and app access/
  )
})

function scriptedClient(responses, clock) {
  const requests = []
  const client = appStoreClient(credentials, {
    now: clock.now,
    sleep: clock.sleep,
    fetchImplementation: async (url, options) => {
      requests.push({ path: url.pathname, method: options.method })
      const next = responses[Math.min(requests.length, responses.length) - 1]
      if (next instanceof Error) throw next
      return next()
    }
  })
  return { client, requests }
}

const appleOutage = () =>
  Response.json({ errors: [{ status: "500", code: "UNEXPECTED_ERROR" }] }, { status: 500 })

test("reads ride out Apple's transient server and network failures with backoff", async () => {
  const clock = fakeClock()
  const { client, requests } = scriptedClient(
    [
      appleOutage,
      new TypeError("fetch failed"),
      () => new Response("Too many requests", { status: 429 }),
      () => Response.json({ data: [{ id: "app" }] })
    ],
    clock
  )
  assert.deepEqual(await findApp(client, "com.example.app"), { id: "app" })
  assert.equal(requests.length, 4)
  assert.deepEqual(clock.delays, [5_000, 15_000, 30_000])
})

test("a persistent read outage stops within the request budget and keeps Apple's error", async () => {
  const clock = fakeClock()
  const { client, requests } = scriptedClient([appleOutage], clock)
  await assert.rejects(client("apps", { timeout: 30_000 }), (error) => {
    assert.ok(error instanceof AppStoreConnectError)
    assert.equal(error.status, 500)
    assert.equal(error.errors[0].code, "UNEXPECTED_ERROR")
    return true
  })
  assert.equal(requests.length, 3)
  assert.deepEqual(clock.delays, [5_000, 15_000])
})

test("writes and client errors are never retried", async () => {
  const clock = fakeClock()
  const writes = scriptedClient([appleOutage], clock)
  await assert.rejects(
    writes.client("betaGroups", { method: "POST", body: {} }),
    /POST betaGroups failed \(500\)/
  )
  assert.equal(writes.requests.length, 1)

  const reads = scriptedClient([() => new Response("Not found", { status: 404 })], clock)
  await assert.rejects(reads.client("apps"), /GET apps failed \(404\)/)
  assert.equal(reads.requests.length, 1)
  assert.deepEqual(clock.delays, [])
})

test("API errors expose HTTP status and Apple error details for retry classification", async () => {
  const body = { errors: [{ code: "NOT_FOUND", detail: "A resource is missing" }] }
  const client = appStoreClient(credentials, {
    now: () => 1_700_000_000_000,
    fetchImplementation: async () => Response.json(body, { status: 404 })
  })
  await assert.rejects(
    client("betaGroups/group/relationships/builds", { method: "POST" }),
    (error) => {
      assert.ok(error instanceof AppStoreConnectError)
      assert.equal(error.status, 404)
      assert.equal(error.method, "POST")
      assert.equal(error.path, "betaGroups/group/relationships/builds")
      assert.deepEqual(error.errors, body.errors)
      return true
    }
  )
})

const alpha = { appId: "app", version: "0.1.120", buildNumber: "3131" }
const valid = {
  type: "builds",
  id: "apple-build",
  attributes: {
    version: "3131",
    processingState: "VALID",
    buildAudienceType: "APP_STORE_ELIGIBLE",
    expired: false
  }
}
const detail = (internalBuildState) => ({
  type: "buildBetaDetails",
  id: "beta-detail",
  attributes: { internalBuildState }
})

test("a late Alpha with no linkage gets its own direct beta detail with fresh credentials", async () => {
  const clock = fakeClock()
  const requests = []
  const client = appStoreClient(credentials, {
    ...clock,
    fetchImplementation: async (url, { headers }) => {
      const token = decode(headers.Authorization.split(".")[1])
      assert.ok(token.iat <= clock.now() / 1000 && token.exp > clock.now() / 1000)
      if (url.pathname === "/v1/builds") {
        if (clock.now() < 21 * 60_000) return Response.json({ data: [] })
        return Response.json({ data: [valid], included: [detail("EXPIRED")] })
      }
      requests.push(url.pathname)
      if (requests.length === 1)
        return Response.json({ errors: [{ code: "NOT_FOUND" }] }, { status: 404 })
      return Response.json({ data: detail("IN_BETA_TESTING") })
    }
  })
  const result = await waitForBuild(client, alpha, clock)
  assert.equal(result.id, valid.id)
  assert.equal(result.betaDetail.attributes.internalBuildState, "IN_BETA_TESTING")
  assert.deepEqual(requests, Array(2).fill("/v1/builds/apple-build/buildBetaDetail"))
  assert.equal(clock.now(), 21 * 60_000 + 15_000)
})

const linkedBuild = {
  ...valid,
  relationships: { buildBetaDetail: { data: { type: "buildBetaDetails", id: "beta-detail" } } }
}

test("direct lookup without an included state preserves terminal errors and rejects unrelated details", async () => {
  for (const [response, error] of [
    [
      detail("MISSING_EXPORT_COMPLIANCE"),
      /cannot enter internal testing: MISSING_EXPORT_COMPLIANCE/
    ],
    [{ ...detail("READY_FOR_BETA_TESTING"), id: "wrong-detail" }, /beta detail/],
    [{ ...detail("READY_FOR_BETA_TESTING"), type: "other" }, /beta detail/],
    [
      {
        ...detail("READY_FOR_BETA_TESTING"),
        relationships: { build: { data: { type: "builds", id: "other" } } }
      },
      /beta detail/
    ]
  ]) {
    const { client } = scriptedClient(
      [
        () => Response.json({ data: [linkedBuild], included: [detail(null)] }),
        () => Response.json({ data: response })
      ],
      fakeClock()
    )
    await assert.rejects(waitForBuild(client, alpha, fakeClock()), error)
  }
})

test("only a pending direct detail can defer readiness, other API failures surface", async () => {
  for (const status of [401, 403, 409, 500]) {
    const clock = fakeClock()
    const { client } = scriptedClient(
      [() => Response.json({ data: [valid] }), () => new Response("request failed", { status })],
      clock
    )
    await assert.rejects(waitForBuild(client, alpha, clock), {
      status,
      path: "builds/apple-build/buildBetaDetail"
    })
  }
})

test("the direct detail shares the remaining deadline and cannot admit a late response", async () => {
  const clock = fakeClock()
  const client = async (path, { timeout }) => {
    if (path === "builds") {
      await clock.sleep(10_000)
      return { data: [valid] }
    }
    assert.equal(timeout, 5_000)
    await clock.sleep(5_000)
    return { data: detail("IN_BETA_TESTING") }
  }
  await assert.rejects(
    waitForBuild(client, alpha, { ...clock, readinessTimeout: 15_000 }),
    /Timed out/
  )
  assert.equal(clock.now(), 15_000)
})

test("ambiguous or inconsistent search results never select an Alpha", async () => {
  for (const [data, reason] of [
    [[valid, { ...valid, id: "other" }], /Multiple builds/],
    [
      [{ ...valid, attributes: { ...valid.attributes, version: "3130" } }],
      /different app or build/
    ],
    [[{ ...valid, relationships: { app: { data: { id: "other" } } } }], /different app or build/],
    [[{ ...valid, id: "" }], /build ID/],
    [{}, /build list/]
  ]) {
    const client = async () => ({ data })
    await assert.rejects(waitForBuild(client, alpha, fakeClock()), reason)
  }
})
