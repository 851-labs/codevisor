import assert from "node:assert/strict"
import { test } from "node:test"

import { cloneResult } from "./clone-project-check.mjs"

const id = "48a15cff-faca-436a-b983-75b80af284b1"
const path = "/work/Site"
const createdAt = "2026-02-01T00:00:00Z"
const later = "2026-02-02T00:00:00Z"
const url = "https://Git.Example/Team/Site.git"
const repoKey = "git.example/team/site"

function project(projectId = id) {
  return {
    id: projectId,
    name: "Site",
    origin: "codevisor",
    createdAt,
    repoKey,
    repoUrl: "git@git.example:team/site",
    locations: [
      {
        id: "place",
        serverId: "local",
        projectId,
        createdAt,
        folderPath: path,
        isGitRepository: true
      }
    ]
  }
}

function other(projectId = "other") {
  const row = project(projectId)
  row.repoKey = "git.example/team/" + projectId.toLowerCase()
  row.repoUrl = "https://" + row.repoKey
  row.createdAt = later
  row.locations[0].id = "place-" + projectId
  row.locations[0].folderPath = "/work/" + projectId
  return row
}

function checkout(projectId = id) {
  return { id: "checkout", serverId: "local", projectId, path, createdAt }
}

function snapshot(eventCursor, projects) {
  return { eventCursor, projects, sessions: [], workspaces: [], checkouts: [] }
}

function fixture(existing) {
  const receipt = project(existing)
  const previous = existing ? [structuredClone(receipt)] : []
  return {
    repo: "/development",
    info: { id: "local", kind: "local", machineId: "mac" },
    baseline: snapshot(7, previous),
    navigation: snapshot(8, [structuredClone(receipt)]),
    receipt,
    id,
    url,
    inspect(folder) {
      assert.equal(folder, path)
      return [9n, 12n, 9007199254740993n]
    }
  }
}

function reject(input) {
  assert.throws(
    () => cloneResult(input),
    (error) =>
      error.constructor === Error &&
      error.message === "Could not verify cloned project" &&
      !("cause" in error) &&
      !("path" in error) &&
      !("url" in error)
  )
}

test("returns the fresh catalog and exact job project after a transport fallback", () => {
  for (const remote of [
    "git@git.example:Team/Site.GIT",
    "ssh://git@git.example:22/TEAM/Site.git/",
    "https://git.example/team/%73ite"
  ]) {
    const input = fixture()
    input.receipt.repoUrl = remote
    input.navigation.projects[0].repoUrl = remote
    input.navigation.checkouts.push(checkout())
    const result = cloneResult(input)
    assert.deepEqual(result, { navigation: input.navigation, project: id })
    assert.equal(result.navigation, input.navigation)
  }
})

test("keeps supported IPv6 and decoded repository identities in the project picker", () => {
  for (const [remote, key] of [
    ["https://[2001:db8::1]/Site.git", "2001:db8::1/site"],
    [
      "https://Git.Example/Org/Build%20Tools/_git/Site.git",
      "git.example/org/build tools/_git/site"
    ],
    ["git@host:groups/~team/Site.git", "host/groups/~team/site"]
  ]) {
    const input = fixture()
    input.url = remote
    for (const row of [input.receipt, input.navigation.projects[0]]) {
      row.repoUrl = remote
      row.repoKey = key
    }
    assert.equal(cloneResult(input).project, id)
  }
})

test("matches nested groups, SSH ports and home-relative paths using API identity", () => {
  const input = fixture()
  input.url = "  git@git.example:acme/group/site.git  "
  for (const row of [input.receipt, input.navigation.projects[0]]) {
    row.repoUrl = "ssh://git@git.example:2222/~Acme/Group/Site.GIT"
    row.repoKey = "git.example/acme/group/site"
  }
  assert.equal(cloneResult(input).project, id)
})

test("adoption can select an existing project with its own ID and registration dates", () => {
  for (const existing of ["existing", id]) {
    const input = fixture(existing)
    input.url = "ssh://git@git.example/team/site.git"
    for (const row of [input.receipt, input.baseline.projects[0], input.navigation.projects[0]]) {
      row.origin = "imported"
      row.locations[0].createdAt = later
    }
    for (const listing of [input.baseline, input.navigation]) {
      listing.sessions.push({ id: "chat", projectId: existing, serverId: "local" })
      listing.checkouts.push(checkout(existing))
      listing.checkouts.push({
        ...checkout(existing),
        id: "linked",
        path: "/linked",
        worktreeId: "tree",
        worktreeName: "linked"
      })
    }
    assert.equal(cloneResult(input).project, existing)
  }
})

test("both clone and adoption require an advancing full local navigation", () => {
  for (const existing of [undefined, "existing"]) {
    for (const cursor of [7, 6, 8.5, Number.MAX_SAFE_INTEGER + 1, "8"]) {
      const input = fixture(existing)
      input.navigation.eventCursor = cursor
      reject(input)
    }
    for (const phase of ["baseline", "navigation"]) {
      for (const patch of [
        { deleted: [] },
        { eventCursor: -1 },
        { eventCursor: undefined },
        { serverId: "LOCAL" },
        { machineId: "different" },
        { checkouts: null },
        { workspaces: undefined },
        { panes: {} },
        { sessions: null }
      ]) {
        const input = fixture(existing)
        Object.assign(input[phase], patch)
        reject(input)
      }
    }
  }
})

test("a remote or unidentified machine cannot verify a clone", () => {
  for (const patch of [{ kind: "remote" }, { machineId: "" }, { id: "elsewhere" }]) {
    const input = fixture()
    Object.assign(input.info, patch)
    reject(input)
  }
  const changed = fixture()
  changed.inspect = () => {
    changed.info.machineId = "different"
    return [9n, 12n, 1n]
  }
  reject(changed)
})

test("a new project needs the exact job ID and fresh registration IDs", () => {
  for (const job of ["other", id.toUpperCase(), "2" + id.slice(1)]) {
    reject({ ...fixture(), id: job })
  }
  const invalid = fixture()
  invalid.id = "not-a-job"
  invalid.receipt = project(invalid.id)
  invalid.navigation.projects[0] = project(invalid.id)
  reject(invalid)

  for (const alias of [id, id.toUpperCase()]) {
    const input = fixture()
    input.baseline.projects.push(other(alias))
    reject(input)
  }
  const reused = fixture()
  reused.baseline.projects.push(other())
  reused.baseline.projects[0].locations[0].id = "PLACE"
  reject(reused)

  const adopted = fixture("existing")
  adopted.navigation.projects.push(other(id))
  reject(adopted)
  reject(fixture(id.toUpperCase()))

  const unregistered = fixture("existing")
  unregistered.baseline.projects = []
  reject(unregistered)
  const disappeared = fixture()
  const previous = other()
  previous.repoUrl = url
  previous.repoKey = repoKey
  disappeared.baseline.projects.push(previous)
  reject(disappeared)
})

test("rejects credentials, unsupported transports and different repositories despite a key", () => {
  for (const remote of [
    "https://user:token@git.example/team/site",
    "https://git.example/team/site?token=secret",
    "ssh://git:secret@git.example/team/site",
    "git@git.example:team/site#token",
    "https://git.example/team/%2e%2e/team/site",
    "file:///team/site",
    "http://git.example/team/site",
    "https://other.example/team/site",
    "git@git.example:team/fork",
    undefined
  ]) {
    reject({ ...fixture(), url: remote })
    const input = fixture()
    input.receipt.repoUrl = remote
    input.navigation.projects[0].repoUrl = remote
    reject(input)
  }
})

test("a completed receipt cannot substitute a different project or location", () => {
  for (const mutate of [
    (row) => (row.name = "Renamed"),
    (row) => (row.createdAt = later),
    (row) => (row.origin = "herdman"),
    (row) => (row.repoUrl = url),
    (row) => (row.defaultRunLocation = "newWorktree"),
    (row) => (row.locations[0].createdAt = later),
    (row) => (row.locations[0].id = "replacement"),
    (row) => (row.locations[0].folderPath = "/moved"),
    (row) => (row.locations[0].isGitRepository = false)
  ]) {
    const fresh = fixture()
    mutate(fresh.navigation.projects[0])
    reject(fresh)
    const existing = fixture("existing")
    mutate(existing.baseline.projects[0])
    reject(existing)
  }
})

test("even matching records must describe a usable visible local Git project", () => {
  const projects = [
    { repoKey: undefined },
    { repoKey: "git.example/team/fork" },
    { isBot: true },
    { isScratch: true },
    { isHidden: true },
    { isArchived: true },
    { isCloning: true },
    { origin: "imported" },
    { origin: "herdman" },
    { name: "bad/name" },
    { worktreeBase: { remote: "origin", branch: "" } },
    { machineId: "foreign" }
  ]
  const locations = [
    { projectId: id.toUpperCase() },
    { serverId: "LOCAL" },
    { serverId: "foreign" },
    { machineId: "foreign" },
    { isGitRepository: undefined },
    { isGitRepository: false },
    { isGitRepository: "true" },
    { retiredAt: later },
    { createdAt: "invalid" },
    { hidden: true },
    { disabled: true },
    { folderPath: "/work/../work/Site" }
  ]
  for (const patch of [...projects, ...locations]) {
    const input = fixture()
    const record = projects.includes(patch) ? input.receipt : input.receipt.locations[0]
    Object.assign(record, patch)
    input.navigation.projects[0] = structuredClone(input.receipt)
    input.inspect = () => [1n, 2n, 3n]
    reject(input)
  }
})

test("aliases and hidden competitors in either snapshot make adoption ambiguous", () => {
  for (const phase of ["baseline", "navigation"]) {
    for (const mutate of [
      (row) => (row.repoKey = repoKey),
      (row) => (row.repoUrl = url),
      (row) => (row.locations[0].folderPath = path),
      (row) => (row.locations[0].folderPath = "/work/site"),
      (row) => (row.locations[0].folderPath = "/work/sub/../Site"),
      (row) => (row.locations[0].id = "PLACE")
    ]) {
      const input = fixture("existing")
      const competitor = other()
      competitor.isHidden = true
      mutate(competitor)
      input[phase].projects.push(competitor)
      reject(input)
    }
    const input = fixture("existing")
    input[phase].projects.push(other("EXISTING"))
    reject(input)
  }
})

test("a second local location cannot disambiguate a clone by its Git flag", () => {
  const input = fixture("existing")
  for (const row of [input.receipt, input.baseline.projects[0], input.navigation.projects[0]]) {
    row.locations.push({
      ...row.locations[0],
      id: "second",
      folderPath: "/second",
      isGitRepository: false
    })
  }
  reject(input)
})

test("a clone past the first catalog page keeps its exact identity and rejects competing claims", () => {
  const input = fixture()
  for (let index = 0; index < 127; index++) input.navigation.projects.push(other("p" + index))
  assert.equal(cloneResult(input).project, id)
  input.navigation.projects.push(other("last"))
  assert.equal(cloneResult(input).project, id)
  input.navigation.projects.at(-1).locations[0].folderPath = path
  reject(input)
})

test("conflicting, managed or reassigned checkout claims block confirmation", () => {
  for (const patch of [
    { path: "/work/site" },
    { path: "/other" },
    { machineId: "other" },
    { serverId: "other" },
    { projectId: id.toUpperCase() },
    { worktreeId: "linked" },
    { worktreeName: "linked" },
    { retiredAt: later },
    { isHidden: true },
    { blocked: true }
  ]) {
    const input = fixture()
    input.navigation.checkouts.push({ ...checkout(), ...patch })
    reject(input)
  }

  const occupied = fixture()
  occupied.baseline.checkouts.push(checkout("previous"))
  reject(occupied)
  const duplicate = fixture()
  duplicate.navigation.checkouts.push(checkout(), { ...checkout(), id: "second" })
  reject(duplicate)
  const changed = fixture("existing")
  changed.baseline.checkouts.push(checkout("existing"))
  changed.navigation.checkouts.push({ ...checkout("existing"), id: "replacement" })
  reject(changed)
})

test("checkout inspection fails privately for invalid, changing or inaccessible folders", () => {
  for (const value of [undefined, [], [1n, 2n, 3], [1n, 2n, 3n, 4n]]) {
    reject({ ...fixture(), inspect: () => value })
  }
  const parts = [9n, 12n, 9007199254740993n]
  reject({
    ...fixture(),
    inspect() {
      parts[2]++
      return parts
    }
  })
  reject({
    ...fixture(),
    inspect() {
      throw Object.assign(new Error(path + url), { path, url })
    }
  })
})
