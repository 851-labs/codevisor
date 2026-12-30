import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"
import { test } from "node:test"

import { publishLocal, publishPreview } from "./publish.mjs"

const repo = "851-labs/codevisor"
const tag = "blood-preview-127"
const commit = "1".repeat(40)
const mac = "Codevisor-Blood-macOS-arm64.zip"
const windows = "Codevisor-Blood-Windows-x64.zip"

function hash(buffer) {
  return createHash("sha256").update(buffer).digest("hex")
}

function fixture(t, local = false) {
  const expectedTag = local ? "blood-local-127" : tag
  const archiveName = local ? "Codevisor-Blood-Local-macOS-arm64.zip" : mac
  const root = mkdtempSync(join(tmpdir(), "blood-preview-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  for (const [dir, app] of [
    ["mac", archiveName],
    ["windows", windows]
  ]) {
    if (local && dir === "windows") continue
    mkdirSync(join(root, dir))
    writeFileSync(join(root, dir, app), app)
  }
  const env = {
    GITHUB_REPOSITORY: repo,
    GITHUB_EVENT_NAME: "workflow_dispatch",
    GITHUB_REF: "refs/heads/main",
    GITHUB_SHA: commit,
    GITHUB_REF_PROTECTED: "true",
    GITHUB_RUN_ID: "127",
    GITHUB_RUN_ATTEMPT: "3",
    MAC_SHA256: hash(archiveName),
    WINDOWS_SHA256: hash(windows)
  }
  const remote = {
    id: 7,
    tag_name: expectedTag,
    target_commitish: commit,
    prerelease: true,
    draft: true,
    assets: []
  }
  const calls = []
  const session = { env, root, remote, calls, adjust: () => {}, ref: commit }
  session.gh = (...args) => {
    calls.push(args)
    const [operation, action, target] = args
    if (operation === "release") {
      assert.equal(target, expectedTag)
      assert.equal(args[args.indexOf("--repo") + 1], repo)
      if (action === "view") return JSON.stringify({ databaseId: 7 })
      assert.ok(args.includes("--prerelease") && args.includes("--latest=false"))
      if (action === "create") {
        assert.ok(args.includes("--draft"))
        assert.equal(args[args.indexOf("--target") + 1], commit)
        remote.assets = args.slice(local ? -2 : -3).map((path) => ({
          name: basename(path),
          digest: "sha256:" + hash(readFileSync(path)),
          state: "uploaded"
        }))
        session.adjust(remote)
      } else {
        assert.equal(action, "edit")
        assert.ok(args.includes("--draft=false"))
        remote.draft = false
      }
      return ""
    }
    assert.equal(operation, "api")
    if (action === `repos/${repo}/git/matching-refs/tags/${expectedTag}`)
      return JSON.stringify(session.references ?? [])
    if (action === `repos/${repo}/releases?per_page=100`) {
      assert.deepEqual(args.slice(2), ["--jq", "map({id, tag_name})"])
      return JSON.stringify(session.prior ? [{ id: remote.id, tag_name: remote.tag_name }] : [])
    }
    if (action === `repos/${repo}/git/ref/tags/${expectedTag}`)
      return JSON.stringify({ object: { sha: session.ref, type: "commit" } })
    assert.equal(action, `repos/${repo}/releases/7`)
    return JSON.stringify(remote)
  }
  return session
}

function releaseNotes(job) {
  const args = job.calls.find(([cmd, action]) => cmd === "release" && action === "create")
  return args[args.indexOf("--notes") + 1]
}

test("local Mac releases have a dedicated tag, verified archive, checksums and connection instructions", (t) => {
  const job = fixture(t, true)
  const name = "Codevisor-Blood-Local-macOS-arm64.zip"
  delete job.env.WINDOWS_SHA256
  assert.equal(publishLocal(job), `https://github.com/${repo}/releases/tag/blood-local-127`)
  assert.deepEqual(
    job.remote.assets.map((a) => a.name),
    [name, "SHA256SUMS"]
  )
  assert.equal(readFileSync(join(job.root, "SHA256SUMS"), "utf8"), `${hash(name)}  ${name}\n`)
  const text = releaseNotes(job)
  assert.match(text, /Connect Read-Only.*is the default/)
  assert.match(text, /Connect and Allow Changes.*interactive mode/)
  assert.match(text, /Settings sync to other machines/)
  assert.match(text, /supported text files in interactive mode.*Save.*update the original/)
  assert.match(text, /Save a Copy….*exports a separate file in either mode/)
  assert.match(text, /never autosaves file edits/)
  assert.match(
    text,
    /Interactive mode saves unsent draft text and attachment copies on this Mac\. Read-Only keeps drafts in memory\./
  )
  assert.match(text, /server/)
  assert.doesNotMatch(text, /Windows/)
})

test("a different local Mac release artifact cannot be substituted before or after upload", (t) => {
  const wrong = fixture(t, true)
  wrong.env.MAC_SHA256 = hash(mac)
  assert.throws(() => publishLocal(wrong), /digest mismatch/)
  assert.deepEqual(wrong.calls, [])
  const altered = fixture(t, true)
  altered.adjust = () => {
    altered.remote.assets[0].name = mac
  }
  assert.throws(() => publishLocal(altered), /asset/)
  assert.equal(altered.remote.draft, true)
})

test("the separate prerelease contains the verified archives and checksums for those exact bytes", (t) => {
  const release = fixture(t)
  assert.equal(publishPreview(release), `https://github.com/${repo}/releases/tag/${tag}`)
  assert.deepEqual(
    release.remote.assets.map((a) => a.name),
    [mac, windows, "SHA256SUMS"]
  )
  assert.equal(
    readFileSync(join(release.root, "SHA256SUMS"), "utf8"),
    `${hash(mac)}  ${mac}\n${hash(windows)}  ${windows}\n`
  )
  assert.equal(release.remote.draft, false)
  const text = releaseNotes(release)
  assert.match(text, /offline workspace/)
  assert.doesNotMatch(text, /Connect Read-Only|Allow Changes|Save a Copy/)
})

test("forks, unprotected branches, pushes, malformed refs and substituted inputs never contact GitHub", (t) => {
  for (const [key, value] of Object.entries({
    GITHUB_REPOSITORY: "other/repo",
    GITHUB_EVENT_NAME: "push",
    GITHUB_REF: "refs/heads/work",
    GITHUB_REF_PROTECTED: "false",
    GITHUB_SHA: "main",
    GITHUB_RUN_ID: "1/2",
    GITHUB_RUN_ATTEMPT: "0",
    MAC_SHA256: hash(windows),
    WINDOWS_SHA256: hash(mac)
  })) {
    const release = fixture(t)
    release.env[key] = value
    assert.throws(() => publishPreview(release), /protected main|digest/)
    assert.equal(release.calls.length, 0)
  }
})

test("the draft stays unpublished if the GitHub assets or release identity disagree", (t) => {
  for (const change of [
    (r) => r.assets.pop(),
    (r) => {
      r.assets[1] = r.assets[0]
    },
    (r) => {
      r.assets[0].digest = hash("altered")
    },
    (r) => {
      r.assets[1].state = "open"
    },
    (r) => {
      r.prerelease = false
    },
    (r) => {
      r.tag_name = "v2.1.0"
    },
    (r) => {
      r.target_commitish = "main"
    }
  ]) {
    const release = fixture(t)
    release.adjust = change
    assert.throws(() => publishPreview(release), /Unexpected Blood release/)
    assert.equal(release.remote.draft, true)
  }
})

test("conflicting existing tags prevent publication before release creation", (t) => {
  const release = fixture(t)
  release.references = [
    { ref: "refs/tags/" + tag, object: { type: "commit", sha: "2".repeat(40) } }
  ]
  assert.throws(() => publishPreview(release), /existing tag/)
  assert.ok(release.calls.every((call) => call[0] === "api"))
})

test("a retried publisher reconciles exact draft and public releases without a second creation", (t) => {
  for (const draft of [true, false]) {
    const release = fixture(t)
    publishPreview(release)
    release.prior = true
    release.remote.draft = draft
    const retry = fixture(t)
    release.root = retry.root
    release.env.GITHUB_RUN_ATTEMPT = "4"
    release.calls.length = 0
    assert.equal(publishPreview(release), `https://github.com/${repo}/releases/tag/${tag}`)
    assert.deepEqual(
      release.calls.filter((a) => a[0] === "release").map((a) => a[1]),
      draft ? ["view", "edit"] : ["view"]
    )
  }
})

test("publication reports an unexpected tag binding", (t) => {
  const release = fixture(t)
  release.ref = "2".repeat(40)
  assert.throws(() => publishPreview(release), /Wrong release commit/)
})
