import assert from "node:assert/strict"
import test from "node:test"

import { accountId, catalog, hooks, inbox, resolve } from "./settings-plugin-guide-fixture.mjs"
import { pluginGuideAction } from "./settings-plugin-guide.mjs"

test("only the checked-in service account and Google steps produce fixed local actions", () => {
  const password = catalog("1password")
  const gmail = catalog("gmail-imap")
  const service = resolve(password)
  const google = resolve(gmail)

  assert.deepEqual(pluginGuideAction(password, service, 0), {
    title: "Open 1Password",
    pluginGuide: "password"
  })
  assert.deepEqual(pluginGuideAction(gmail, google, 1), {
    title: "Open 2-Step Verification",
    pluginGuide: "google-verify"
  })
  assert.deepEqual(pluginGuideAction(gmail, google, 2), {
    title: "Create App Password",
    pluginGuide: "google-password"
  })
  assert.equal(pluginGuideAction(password, service, 1), undefined)
  for (const index of [0, 3, 4, -1, 1.5, "1", null, undefined]) {
    assert.equal(pluginGuideAction(gmail, google, index), undefined)
  }
})

test("Slack returns just the encoded compact manifest with a production inbox", () => {
  const entry = catalog("slack")
  for (const id of [inbox, Buffer.alloc(16, 255).toString("base64url"), "a-_".repeat(7) + "A"]) {
    const guide = resolve(entry, hooks + id)
    const expected = structuredClone(entry.accounts.guide.steps[0].link.query.manifest_json)
    expected.settings.event_subscriptions.request_url = hooks + id
    const action = pluginGuideAction(entry, guide, 0)
    assert.deepEqual(action, {
      title: "Create Slack App",
      pluginGuide: "slack",
      manifest: encodeURIComponent(JSON.stringify(expected))
    })
    assert.match(action.manifest, /^(?:[\w.~-]|%[0-9A-F]{2})+$/)
    assert.equal(pluginGuideAction(entry, guide, 1), undefined)
    assert.equal(pluginGuideAction(entry, guide, 2), undefined)
  }
})

test("a guide requires the matching bundled first-party identity and generated account UUID", () => {
  const entry = catalog("1password")
  const guide = resolve(entry)
  for (const change of [
    { id: "dev.codevisor/other" },
    { name: "Slack" },
    { publisher: "example.invalid" },
    { source: "popular" },
    { transport: "http" },
    { install: { kind: "package" } },
    { install: { kind: "bundled", url: "https://sample.invalid" } },
    { version: "" },
    { url: "https://sample.invalid" },
    { accounts: undefined }
  ]) {
    assert.equal(pluginGuideAction({ ...entry, ...change }, guide, 0), undefined)
  }
  for (const id of [
    null,
    [accountId],
    "example",
    accountId + "\n",
    accountId.replace("-4", "-3")
  ]) {
    assert.equal(pluginGuideAction(entry, { ...guide, accountId: id }, 0), undefined)
  }
  assert.equal(pluginGuideAction(entry, resolve(catalog("slack")), 0), undefined)
  assert.equal(pluginGuideAction(entry, undefined, 0), undefined)
  assert.equal(pluginGuideAction(null, guide, 0), undefined)
})

test("the setup fixture's fake links never create actions", () => {
  for (const slug of ["1password", "gmail-imap", "slack"]) {
    const entry = catalog(slug)
    const { steps } = entry.accounts.guide
    for (const { link } of steps) {
      if (!link) continue
      link.title = "private-metadata"
      link.url = "https://sample.invalid/create"
      if (slug === "gmail-imap") link.url += "?authuser={{fields.email}}"
      if (slug === "slack") link.query = { manifest_json: { request_url: "{{ingress.slack}}" } }
    }
    const guide = resolve(entry)
    if (slug === "slack") guide.steps[0].link.url = "https://sample.invalid/?private-metadata"
    for (const index of steps.keys())
      assert.equal(pluginGuideAction(entry, guide, index), undefined)
  }
})

test("neither side can redirect a static link or substitute a private field", () => {
  for (const [slug, index] of [
    ["1password", 0],
    ["gmail-imap", 1],
    ["gmail-imap", 2]
  ]) {
    const entry = catalog(slug)
    const guide = resolve(entry)
    const { url } = entry.accounts.guide.steps[index].link
    for (const change of [
      { title: "private-metadata" },
      { query: { redirect: "https://sample.invalid" } },
      { url: "javascript:alert(1)" },
      { url: url.replace("https:", "http:") },
      { url: url.replace("https://", "https://user@") },
      { url: url.replace(".com/", ".com.sample.invalid/") },
      { url: url.replace(".com/", ".com:443/") },
      { url: url.replace(".com/", ".com/hidden/../") },
      { url: url + "#https://sample.invalid" },
      { url: url + "\n" },
      { url: url + "?next=hidden" }
    ]) {
      checkLinkChange(entry, guide, index, change)
    }
  }
})

function checkLinkChange(entry, guide, index, change) {
  const changed = structuredClone(entry)
  Object.assign(changed.accounts.guide.steps[index].link, change)
  const resolved = structuredClone(guide)
  Object.assign(resolved.steps[index].link, change)
  assert.equal(pluginGuideAction(entry, resolved, index), undefined)
  assert.equal(pluginGuideAction(changed, guide, index), undefined)
  assert.equal(pluginGuideAction(changed, resolved, index), undefined)
}

test("Gmail requires the literal placeholder in the correct step with no extra targets", () => {
  const entry = catalog("gmail-imap")
  const guide = resolve(entry)
  const { steps } = guide
  for (const value of [
    "private%40sample.invalid",
    "{{fields.appPassword}}",
    "%7B%7Bfields.email%7D%7D",
    "{{fields.email}}&next=hidden"
  ]) {
    checkLinkChange(entry, guide, 1, { url: steps[1].link.url.replace("{{fields.email}}", value) })
  }
  checkLinkChange(entry, guide, 1, steps[2].link)
  for (const change of [
    { fields: ["email"] },
    { fields: null },
    { url: "https://sample.invalid" },
    { detail: "changed" },
    { link: undefined }
  ]) {
    const altered = structuredClone(guide)
    Object.assign(altered.steps[1], change)
    assert.equal(pluginGuideAction(entry, altered, 1), undefined)
  }
  steps[0].link = steps[1].link
  assert.equal(pluginGuideAction(entry, guide, 1), undefined)
})

test("Slack rejects noncanonical or hidden destinations in the resolved link", () => {
  const entry = catalog("slack")
  const guide = resolve(entry)
  const { url } = guide.steps[0].link
  for (const invalid of [
    null,
    [url],
    url.replace("https:", "file:"),
    url.replace("slack.com", "slack.com@sample.invalid"),
    url.replace("/apps", "/other/../apps"),
    url.replace("new_app=1", "new_app=0"),
    url.replace("new_app=1", "new_app=1&new_app=1"),
    url.replace("%7B", "%7B%20"),
    url.replace("%7B", "%7B%22settings%22%3A%7B%7D%2C"),
    url.replace("%7B", "%257B"),
    url.replace("%20", "+"),
    url.replace("%7B", "%zz"),
    url + "&manifest_json=%7B%7D",
    url + "#hidden",
    url + "\n"
  ]) {
    guide.steps[0].link.url = invalid
    assert.equal(pluginGuideAction(entry, guide, 0), undefined)
  }
})

test("Slack rejects foreign, malformed and noncanonical Cloud inboxes", () => {
  const entry = catalog("slack")
  for (const hook of [
    "{{ingress.slack}}",
    hooks.replace("https:", "http:") + inbox,
    hooks.replace(".dev", ".dev.sample.invalid") + inbox,
    hooks.replace("cloud", "realtime-rehearsal") + inbox,
    hooks.replace(".dev", ".dev:443") + inbox,
    hooks.replace("cloud", "user@cloud") + inbox,
    hooks.replace("/i/", "/i/../i/") + inbox,
    hooks + accountId,
    hooks + inbox.slice(1),
    hooks + inbox.slice(1) + "B",
    hooks + inbox + "=",
    hooks + inbox + "?redirect=hidden",
    hooks + inbox + "#hidden",
    hooks + inbox + "/",
    hooks + inbox + "%2Fhidden",
    hooks + inbox + "\n"
  ]) {
    assert.equal(pluginGuideAction(entry, resolve(entry, hook), 0), undefined, hook)
  }
})

test("even matching Slack links cannot extend the catalog manifest or permissions", () => {
  const entry = catalog("slack")
  const guide = resolve(entry)
  for (const mutate of [
    (manifest) => {
      manifest.display_information.description = "private-metadata"
    },
    (manifest) => {
      manifest.settings.socket_mode_enabled = true
    },
    (manifest) => {
      manifest.settings.event_subscriptions.user_events.pop()
    },
    (manifest) => {
      manifest.settings.event_subscriptions.request_url = hooks + inbox
    },
    (manifest) => {
      manifest.oauth_config.scopes.user.push("admin")
    },
    (manifest) => {
      manifest.oauth_config.scopes.user[0] = "chat:write"
    },
    (manifest) => {
      manifest.oauth_config.scopes.bot = ["chat:write"]
    },
    (manifest) => {
      manifest.oauth_config.redirect_urls = ["https://sample.invalid"]
    },
    (manifest) => {
      manifest.features = {}
    }
  ]) {
    const changed = structuredClone(entry)
    mutate(changed.accounts.guide.steps[0].link.query.manifest_json)
    const resolved = resolve(changed)
    assert.equal(pluginGuideAction(changed, guide, 0), undefined)
    assert.equal(pluginGuideAction(changed, resolved, 0), undefined)
    if (resolved.steps[0].link.url !== guide.steps[0].link.url)
      assert.equal(pluginGuideAction(entry, resolved, 0), undefined)
  }
})

test("Slack only accepts the catalog create link and one resolved manifest parameter", () => {
  const entry = catalog("slack")
  const guide = resolve(entry)
  const source = entry.accounts.guide.steps[0].link
  checkLinkChange(entry, guide, 0, { title: "private-metadata" })
  checkLinkChange(entry, guide, 0, { query: { ...source.query, next: "https://sample.invalid" } })
  source.url = "https://sample.invalid/apps?new_app=1"
  assert.equal(pluginGuideAction(entry, guide, 0), undefined)
})
