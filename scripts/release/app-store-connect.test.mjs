import assert from "node:assert/strict"
import test from "node:test"

import {
  AppStoreConnectError,
  deliverInternalBuild,
  internalGroup,
  waitForBuild
} from "./app-store-connect.mjs"
import { fakeClock } from "./testflight-test-support.mjs"

const build = { appId: "app", version: "1.2.3", buildNumber: "42" }
const validBuild = {
  id: "build",
  type: "builds",
  attributes: { processingState: "VALID", buildAudienceType: "APP_STORE_ELIGIBLE", expired: false },
  relationships: { buildBetaDetail: { data: { type: "buildBetaDetails", id: "detail" } } }
}
const group = {
  id: "group",
  type: "betaGroups",
  attributes: { name: "Alpha", isInternalGroup: true }
}

function buildResponse(internalBuildState = "READY_FOR_BETA_TESTING") {
  return {
    data: [validBuild],
    included: [
      { type: "buildBetaDetails", id: "unrelated", attributes: { internalBuildState: "EXPIRED" } },
      { type: "buildBetaDetails", id: "detail", attributes: { internalBuildState } }
    ]
  }
}

function deliveryFixture({ post = () => {}, membership } = {}) {
  let assigned = false
  const counts = { posts: 0, reads: 0 }
  const client = async (path, options = {}) => {
    if (path === "builds" && options.query["filter[betaGroups]"]) {
      assert.equal(options.query["filter[id]"], "build")
      assert.equal(options.query["filter[betaGroups]"], "group")
      counts.reads += 1
      let present = assigned
      if (membership) present = await membership(counts.reads)
      return { data: present ? [validBuild] : [] }
    }
    if (path === "builds") return buildResponse()
    if (path === "betaGroups") return { data: [group] }
    assert.equal(path, "betaGroups/group/relationships/builds")
    assert.equal(options.method, "POST")
    assert.deepEqual(options.body, { data: [{ type: "builds", id: "build" }] })
    counts.posts += 1
    post(counts.posts, options)
    assigned = true
    return undefined
  }
  const run = (options) =>
    deliverInternalBuild(
      client,
      build,
      async () => assert.fail("Existing builds must not upload"),
      options
    )
  return { counts, run }
}

function missingBuildError(id = "build", type = "builds", status = 404) {
  return new AppStoreConnectError(
    "POST",
    "betaGroups/group/relationships/builds",
    status,
    JSON.stringify({
      errors: [
        { code: "NOT_FOUND", detail: `There is no resource of type '${type}' with id '${id}'` }
      ]
    })
  )
}

test("readiness waits for the matching beta detail after processing becomes valid", async () => {
  const states = [
    { data: [] },
    { data: [{ ...validBuild, attributes: { processingState: "PROCESSING" } }] },
    { data: [validBuild] },
    buildResponse("PROCESSING"),
    buildResponse("IN_EXPORT_COMPLIANCE_REVIEW"),
    buildResponse()
  ]
  const clock = fakeClock()
  let directReads = 0
  const result = await waitForBuild(
    async (path, { query }) => {
      if (path === "builds/build/buildBetaDetail") {
        directReads += 1
        return { data: null }
      }
      assert.equal(path, "builds")
      assert.equal(query["filter[app]"], "app")
      assert.equal(query["filter[version]"], "42")
      assert.equal(query["filter[preReleaseVersion.version]"], "1.2.3")
      assert.equal(query["filter[preReleaseVersion.platform]"], "IOS")
      assert.equal(query.include, "buildBetaDetail")
      return states.shift()
    },
    build,
    clock
  )
  assert.equal(result.id, "build")
  assert.equal(result.betaDetail.attributes.internalBuildState, "READY_FOR_BETA_TESTING")
  assert.equal(directReads, 1)
  assert.deepEqual(clock.delays, Array(5).fill(15_000))
})

test("a build already in internal testing is ready without sleeping", async () => {
  const result = await waitForBuild(async () => buildResponse("IN_BETA_TESTING"), build, {
    sleep: async () => assert.fail("A ready build must not sleep")
  })
  assert.equal(result.id, "build")
})

test("unusable internal testing states fail with an actionable reason", async () => {
  for (const state of ["PROCESSING_EXCEPTION", "EXPIRED", "MISSING_EXPORT_COMPLIANCE"]) {
    await assert.rejects(
      waitForBuild(async () => buildResponse(state), build, {
        sleep: async () => assert.fail("Terminal states must not sleep")
      }),
      new RegExp(`cannot enter internal testing: ${state}`)
    )
  }
})

test("readiness timeout reports a valid build's missing beta detail", async () => {
  await assert.rejects(
    waitForBuild(
      async (path) => {
        if (path === "builds") return { data: [validBuild] }
        return { data: { type: "buildBetaDetails", id: "detail", attributes: {} } }
      },
      build,
      { ...fakeClock(), readinessTimeout: 15_000 }
    ),
    /processing=VALID, internal=not available.*build.*detail.*direct.*missing/
  )
})

test("processing fails promptly on rejected, internal-only, unknown-audience, or expired builds", async () => {
  for (const [attributes, message] of [
    [{ processingState: "FAILED" }, /Apple rejected/],
    [{ processingState: "INVALID" }, /Apple rejected/],
    [{ processingState: "VALID", buildAudienceType: "INTERNAL_ONLY" }, /APP_STORE_ELIGIBLE/],
    [{ processingState: "VALID" }, /APP_STORE_ELIGIBLE/],
    [{ processingState: "VALID", expired: true }, /expired/]
  ]) {
    await assert.rejects(
      waitForBuild(async () => ({ data: [{ ...validBuild, attributes }] }), build, {
        sleep: async () => assert.fail("Terminal states must not sleep")
      }),
      message
    )
  }
})

test("processing timeout includes requests and caps the final sleep at 45 minutes", async () => {
  const clock = fakeClock()
  let requests = 0
  await assert.rejects(
    waitForBuild(
      async () => {
        requests += 1
        await clock.sleep(1_000)
        return { data: [] }
      },
      build,
      clock
    ),
    /Timed out.*processing=not found/
  )
  assert.equal(clock.now(), 45 * 60_000)
  assert.equal(requests, 169)
  assert.equal(clock.delays.at(-1), 11_000)
})

test("readiness cannot switch builds between preflight and assignment", async () => {
  let reads = 0
  const client = async () => {
    const response = buildResponse()
    if (++reads > 1) response.data = [{ ...validBuild, id: "other" }]
    return response
  }
  await assert.rejects(deliverInternalBuild(client, build, assert.fail, fakeClock()), /build ID/)
})

test("delivery uploads an App Store eligible build once and assigns only an internal group", async () => {
  const operations = []
  let uploaded = false
  let assigned = false
  const client = async (path, options = {}) => {
    operations.push([path, options.method ?? "GET"])
    if (path === "builds" && options.query["filter[betaGroups]"])
      return { data: assigned ? [validBuild] : [] }
    if (path === "builds") return uploaded ? buildResponse() : { data: [] }
    if (path === "betaGroups" && options.method !== "POST") return { data: [] }
    if (path === "betaGroups") {
      assert.deepEqual(options.body.data.attributes, {
        name: "Alpha",
        isInternalGroup: true,
        hasAccessToAllBuilds: false,
        publicLinkEnabled: false
      })
      assert.equal(options.body.data.relationships.app.data.id, "app")
      return { data: group }
    }
    assert.equal(path, "betaGroups/group/relationships/builds")
    assert.deepEqual(options.body, { data: [{ type: "builds", id: "build" }] })
    assigned = true
    return undefined
  }
  await deliverInternalBuild(client, build, async () => {
    operations.push(["upload", "POST"])
    uploaded = true
  })
  assert.deepEqual(operations, [
    ["builds", "GET"],
    ["upload", "POST"],
    ["builds", "GET"],
    ["betaGroups", "GET"],
    ["betaGroups", "POST"],
    ["builds", "GET"],
    ["betaGroups/group/relationships/builds", "POST"],
    ["builds", "GET"]
  ])
})

test("a delivery retry reuses an uploaded build and its existing internal group", async () => {
  const fixture = deliveryFixture()
  await fixture.run(fakeClock())
  assert.deepEqual(fixture.counts, { posts: 1, reads: 2 })
})

test("rerunning an assigned build verifies membership without another write", async () => {
  const fixture = deliveryFixture({ membership: () => true })
  await fixture.run(fakeClock())
  assert.deepEqual(fixture.counts, { posts: 0, reads: 1 })
})

test("assignment retries the known build's 404 with capped backoff then verifies membership", async () => {
  const clock = fakeClock()
  const fixture = deliveryFixture({
    post: (attempt) => {
      if (attempt <= 4) throw missingBuildError()
    }
  })
  await fixture.run(clock)
  assert.deepEqual(clock.delays, [15_000, 30_000, 60_000, 60_000])
  assert.deepEqual(fixture.counts, { posts: 5, reads: 6 })
})

test("accepted assignment waits for visible membership without repeating the POST", async () => {
  const clock = fakeClock()
  const fixture = deliveryFixture({ membership: (read) => read >= 4 })
  await fixture.run(clock)
  assert.deepEqual(clock.delays, [15_000, 30_000])
  assert.deepEqual(fixture.counts, { posts: 1, reads: 4 })
})

test("a persistent build 404 stops at the deadline and preserves Apple's error", async () => {
  const clock = fakeClock()
  const error = missingBuildError()
  const fixture = deliveryFixture({
    post: () => {
      throw error
    }
  })
  await assert.rejects(fixture.run({ ...clock, assignmentTimeout: 40_000 }), (failure) => {
    assert.match(failure.message, /Timed out assigning TestFlight build build to Alpha/)
    assert.match(failure.message, /Last error: App Store Connect POST.*404/)
    assert.equal(failure.cause, error)
    return true
  })
  assert.equal(clock.now(), 40_000)
  assert.deepEqual(clock.delays, [15_000, 25_000])
  assert.equal(fixture.counts.posts, 2)
})

test("unconfirmed membership times out even when Apple accepted the assignment", async () => {
  const fixture = deliveryFixture({ membership: () => false })
  await assert.rejects(
    fixture.run({ ...fakeClock(), assignmentTimeout: 40_000 }),
    /assignment accepted, membership not visible/
  )
  assert.equal(fixture.counts.posts, 1)
})

test("assignment remains pending before the deadline and does not retry at the deadline", async () => {
  let elapsed = 0
  let settled = false
  const sleeping = Promise.withResolvers()
  const resume = Promise.withResolvers()
  const fixture = deliveryFixture({
    post: () => {
      throw missingBuildError()
    }
  })
  const delivery = fixture
    .run({
      assignmentTimeout: 15_000,
      now: () => elapsed,
      sleep: async (delay) => {
        assert.equal(delay, 15_000)
        sleeping.resolve()
        await resume.promise
      }
    })
    .finally(() => {
      settled = true
    })
  const rejected = assert.rejects(delivery, /Timed out assigning/)
  await sleeping.promise
  elapsed = 14_999
  assert.equal(settled, false)
  assert.equal(fixture.counts.posts, 1)
  elapsed = 15_000
  resume.resolve()
  await rejected
  assert.equal(fixture.counts.posts, 1)
})

test("assignment includes request time in the deadline and limits the request budget", async () => {
  let elapsed = 0
  const error = new Error("Request timed out")
  const fixture = deliveryFixture({
    post: (_attempt, options) => {
      assert.equal(options.timeout, 40_000)
      elapsed = 40_000
      throw error
    }
  })
  await assert.rejects(
    fixture.run({ assignmentTimeout: 40_000, now: () => elapsed }),
    (failure) => {
      assert.match(failure.message, /Timed out assigning.*Request timed out/)
      assert.equal(failure.cause, error)
      return true
    }
  )
  assert.deepEqual(fixture.counts, { posts: 1, reads: 1 })
})

test("assignment does not retry unrelated resources, authorization, validation, or malformed errors", async () => {
  for (const error of [
    missingBuildError("another-build"),
    missingBuildError("group", "betaGroups"),
    missingBuildError("build", "builds", 401),
    missingBuildError("build", "builds", 403),
    missingBuildError("build", "builds", 409),
    new AppStoreConnectError("POST", "betaGroups/group/relationships/builds", 404, "Not found"),
    new Error("Network connection lost")
  ]) {
    const fixture = deliveryFixture({
      post: () => {
        throw error
      }
    })
    await assert.rejects(
      fixture.run({
        sleep: async () => assert.fail("Permanent errors must not sleep")
      }),
      (failure) => failure === error
    )
    assert.equal(fixture.counts.posts, 1)
  }
})

function groupLister(groups, queries = []) {
  return async (path, options = {}) => {
    assert.equal(path, "betaGroups")
    assert.equal(options.method, undefined)
    queries.push(options.query)
    return { data: groups }
  }
}

const betaGroup = (id, name, isInternalGroup) => ({
  id,
  type: "betaGroups",
  attributes: { name, isInternalGroup }
})

test("a matching external group is never used for internal delivery", async () => {
  await assert.rejects(
    internalGroup(groupLister([betaGroup("external", "Alpha", false)]), "app"),
    /group Alpha is external/
  )
})

test("the internal group is chosen by exact name when other groups share the name", async () => {
  const queries = []
  const chosen = await internalGroup(
    groupLister(
      [
        betaGroup("external", "Alpha", false),
        betaGroup("prefixed", "Alpha Testers", true),
        betaGroup("internal", "Alpha", true)
      ],
      queries
    ),
    "app"
  )
  assert.equal(chosen.id, "internal")
  assert.equal(queries[0]["filter[app]"], "app")
  assert.equal(queries[0]["filter[name]"], "Alpha")
})

test("several internal groups with the name fail with their IDs", async () => {
  await assert.rejects(
    internalGroup(
      groupLister([betaGroup("first", "Alpha", true), betaGroup("second", "Alpha", true)]),
      "app"
    ),
    /Multiple internal TestFlight groups are named Alpha: first, second\. Set the IOS_TESTFLIGHT_INTERNAL_GROUP_ID/
  )
})

test("a configured group ID wins over name matching", async () => {
  const queries = []
  const chosen = await internalGroup(
    groupLister([betaGroup("second", "Alpha", true)], queries),
    "app",
    { id: "second" }
  )
  assert.equal(chosen.id, "second")
  assert.deepEqual(queries, [{ "filter[app]": "app", "filter[id]": "second" }])
})

test("a configured group ID must name an internal group in the app", async () => {
  await assert.rejects(
    internalGroup(groupLister([]), "app", { id: "missing" }),
    /group missing does not exist in this app/
  )
  await assert.rejects(
    internalGroup(groupLister([betaGroup("external", "Beta", false)]), "app", { id: "external" }),
    /group external is external/
  )
})

test("delivery assigns the configured group", async () => {
  let assigned = false
  const client = async (path, options = {}) => {
    if (path === "builds" && options.query["filter[betaGroups]"]) {
      assert.equal(options.query["filter[betaGroups]"], "second")
      return { data: assigned ? [validBuild] : [] }
    }
    if (path === "builds") return buildResponse()
    if (path === "betaGroups") {
      assert.equal(options.query["filter[id]"], "second")
      return { data: [betaGroup("second", "Alpha", true)] }
    }
    assert.equal(path, "betaGroups/second/relationships/builds")
    assigned = true
    return undefined
  }
  const result = await deliverInternalBuild(
    client,
    build,
    async () => assert.fail("Existing builds must not upload"),
    { groupId: "second" }
  )
  assert.equal(result.group.id, "second")
})

test("a new group must be confirmed as internal before assignment", async () => {
  for (const isInternalGroup of [undefined, false]) {
    const client = async (path, { method }) => {
      if (path === "builds") return buildResponse()
      assert.equal(path, "betaGroups")
      if (method === "POST") return { data: betaGroup("new", "Alpha", isInternalGroup) }
      return { data: [] }
    }
    await assert.rejects(
      deliverInternalBuild(client, build, assert.fail, fakeClock()),
      /confirmed internal/
    )
  }
})
