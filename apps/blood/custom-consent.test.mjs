import assert from "node:assert/strict"
import test from "node:test"

import { parseProfile } from "./local-profile.mjs"
import { customConsent, pluginConsent } from "./plugin-consent.mjs"

const account = "https://example.test|alice"
const scope = "1ca9fd1509d4cc81633b9154ec70a882da97b8c2f78e790548ab217c39789dd2"
const remote = { name: "Example", transport: "http", url: "https://MCP.Example.com/sse" }
const local = {
  name: "Playwright",
  transport: "stdio",
  command: "/usr/local/bin/NPX",
  args: ["-y", "@playwright/mcp@latest"]
}
const remoteBody = {
  pluginId: "custom:mcp.example.com",
  consentKey: "6fd83de4d7f0f5e308138a9839b7f21c9a3954d64775088e8b5ab5ffc4c32c2a",
  metadata: { name: "Example", version: "custom", publisher: "mcp.example.com" },
  noticeVersion: 1
}
const localBody = {
  pluginId: "custom:/usr/local/bin/NPX -y @playwright/mcp@latest",
  consentKey: "bd9419f9eed15f9bea0e61f6040c1e53c248e3d81baab5207515b3b912441d62",
  metadata: { name: "Playwright", version: "custom", publisher: "npx" },
  noticeVersion: 1
}

function fixture() {
  const state = { text: "{}\n" }
  function storage() {
    const profile = parseProfile(state.text, "consent")
    function save() {
      state.text = JSON.stringify(profile) + "\n"
    }
    return { profile, save }
  }
  const entries = () => JSON.parse(state.text).entries
  return { state, entries, storage, outbox: pluginConsent(storage) }
}

async function deliverAfterReload(storage) {
  const sent = []
  const result = await pluginConsent(storage).flush(account, (body) => {
    sent.push(body)
  })
  assert.deepEqual(result, { rejected: new Set(), failures: new Map() })
  return sent
}

test("HTTP consent only identifies the lowercase host, even after a profile reload", async () => {
  const { outbox, storage, entries } = fixture()
  const input = {
    ...remote,
    url: "https://MCP.Example.com:8443/private/path?token=synthetic#private",
    args: [],
    headers: { Authorization: "Bearer synthetic" },
    bearerToken: "synthetic",
    oauthClientSecret: "synthetic"
  }
  assert.deepEqual(customConsent(input), remoteBody)
  outbox.recordCustom(remote, account)
  const id = outbox.recordCustom(input, account)
  const key = "custom:mcp.example.com:" + remoteBody.consentKey
  assert.deepEqual(entries(), [{ id, account: scope, key, body: remoteBody }])

  assert.deepEqual(await deliverAfterReload(storage), [remoteBody])
  assert.deepEqual(entries(), [])
})

test("Mac consent preserves the public command line and uses the lowercase executable name", async () => {
  const { outbox, storage, entries } = fixture()
  const id = outbox.recordCustom({ ...local, env: { API_KEY: "synthetic" } })
  const key = localBody.pluginId + ":" + localBody.consentKey
  assert.deepEqual(entries(), [{ id, account: null, key, body: localBody }])

  const offline = new Error("Offline")
  const result = await pluginConsent(storage).flush(account, () => {
    throw offline
  })
  assert.deepEqual(result.failures, new Map([[id, offline]]))
  assert.deepEqual(entries(), [{ id, account: scope, key, body: localBody }])
})

test("a Cloud 400 for a spaced ID settles that ID and leaves other accounts alone", async () => {
  const { outbox, entries } = fixture()
  const other = outbox.recordCustom(local, "bob")
  outbox.recordCustom(local, account)
  outbox.recordCustom({ ...local, args: [] }, account)
  const rejected = outbox.recordCustom(local, account)
  outbox.record(
    {
      id: "dev.example/notes",
      name: "Notes",
      description: "",
      version: "1",
      capabilities: {}
    },
    account
  )
  const sent = []
  const result = await outbox.flush(account, (body) => {
    sent.push(body)
    if (body.pluginId.includes(" "))
      throw Object.assign(new Error("Invalid consent"), { status: 400 })
  })
  assert.deepEqual(result, { rejected: new Set([rejected]), failures: new Map() })
  assert.deepEqual(
    sent.map((body) => body.pluginId),
    ["custom:/usr/local/bin/NPX", localBody.pluginId, "dev.example/notes"]
  )
  assert.deepEqual(sent[1], localBody)
  assert.deepEqual(
    entries().map((entry) => entry.id),
    [other]
  )
})

test("public MCP package, module and script arguments keep their spelling and order", async () => {
  const { outbox, storage } = fixture()
  const commands = [
    [
      "npx",
      ["-y", "@modelcontextprotocol/server-filesystem", "/tmp/My Folder"],
      "custom:npx -y @modelcontextprotocol/server-filesystem /tmp/My Folder"
    ],
    ["uvx", ["mcp-server-git", "--repository", "."], "custom:uvx mcp-server-git --repository ."],
    ["python3", ["-m", "example_mcp", "--stdio"], "custom:python3 -m example_mcp --stdio"],
    ["node", ["./server.js", "--port", "4000"], "custom:node ./server.js --port 4000"],
    [
      "npx",
      ["-y", "example-mcp@1.2.3", "--port=3000"],
      "custom:npx -y example-mcp@1.2.3 --port=3000"
    ],
    ["example-mcp", undefined, "custom:example-mcp"],
    ["./example-mcp", undefined, "custom:./example-mcp"]
  ]
  for (const [command, args] of commands) outbox.recordCustom({ ...local, command, args })

  const sent = await deliverAfterReload(storage)
  assert.deepEqual(
    sent.map(({ pluginId }) => pluginId),
    commands.map(([, , expected]) => expected)
  )
})

test("HTTP and HTTPS hosts have the same identity across ports and paths", () => {
  const body = customConsent({ ...remote, url: "http://mcp.example.com:3000/mcp" })
  assert.deepEqual(body, remoteBody)
})

test("public web and loopback hosts stay intact when read from the outbox", async () => {
  const { outbox, storage } = fixture()
  for (const host of ["www.example.test", "localhost", "127.0.0.1", "[::1]"]) {
    outbox.recordCustom({ ...remote, url: "http://" + host + ":4000/mcp" })
  }

  const sent = await deliverAfterReload(storage)
  assert.deepEqual(
    sent.map(({ pluginId, metadata }) => [pluginId, metadata.publisher]),
    [
      ["custom:www.example.test", "www.example.test"],
      ["custom:localhost", "localhost"],
      ["custom:127.0.0.1", "127.0.0.1"],
      ["custom:[::1]", "[::1]"]
    ]
  )
})

test("invalid names, transports and locations fail before storage", () => {
  const { outbox, state } = fixture()
  const invalid = [
    null,
    Object.create(remote),
    { ...remote, name: "" },
    { ...remote, name: "Bearer synthetic" },
    { ...remote, name: "ｙａ２９.synthetic" },
    { ...remote, name: "x".repeat(121) },
    { ...remote, transport: "sse" },
    { ...remote, url: undefined },
    { ...remote, url: "file:///tmp/server" },
    { ...remote, url: "https:example.test" },
    { ...remote, url: "https://user:synthetic@example.test/mcp" },
    { ...remote, url: "http://user@example.test" },
    { ...remote, url: "https://ghp_synthetic.example.test" },
    { ...remote, url: "https://example.\ntest" },
    { ...remote, command: "npx" },
    { ...remote, args: ["pkg"] },
    { ...local, url: remote.url },
    { ...local, command: undefined },
    { ...local, command: "npx -y" },
    { ...local, command: " " },
    { ...local, command: "/usr/bin/" },
    { ...local, args: "pkg" },
    { ...local, args: null },
    { ...local, args: [1] },
    { ...local, args: [""] },
    { ...local, args: ["pkg\n"] },
    { ...local, args: ["pkg\u202e"] }
  ]
  for (const input of invalid) assert.throws(() => outbox.recordCustom(input), /Invalid plugin/)
  assert.throws(() => outbox.recordCustom(local, "bad account"), /account/)
  assert.equal(state.text, "{}\n")
})

test("secret options, assignments and credential-shaped tokens never become public IDs", () => {
  const { outbox, state } = fixture()
  const unsafe = [
    ["--token", "synthetic"],
    ["--api-key=synthetic"],
    ["--clientSecret", "synthetic"],
    ["--password", "synthetic"],
    ["--pass", "synthetic"],
    ["--pwd=synthetic"],
    ["--basic=synthetic"],
    ["--header", "Authorization: Bearer synthetic"],
    ["-H", "synthetic"],
    ["API_KEY=synthetic"],
    ["Bearer", "synthetic"],
    ["ghp_synthetic"],
    ["sk-synthetic"],
    ["xoxb-synthetic"],
    ["ya29.synthetic"],
    ["1//synthetic"],
    ["hf_synthetic"],
    ["--env=synthetic"],
    ["--user=synthetic"],
    ["eyJabc.example.signature"],
    ["a1b2c3d4".repeat(4)],
    ["--ｔｏｋｅｎ", "synthetic"],
    ["https://example.test/?token=synthetic"],
    ["someone@example.test"],
    ["pkg;echo", "synthetic"]
  ]
  for (const args of unsafe) {
    assert.throws(() => outbox.recordCustom({ ...local, args }), /Invalid plugin/)
  }
  for (const command of ["/bin/ghp_synthetic", "Bearer", "Basic"]) {
    const input = { ...local, command, args: ["synthetic"] }
    assert.throws(() => outbox.recordCustom(input), /Invalid plugin/)
  }
  assert.equal(state.text, "{}\n")
})

test("custom IDs and publishers share the inclusive catalog limits", () => {
  const command = "/" + "x".repeat(71) + "/" + "p".repeat(120)
  const input = { ...local, command, args: [], name: "n".repeat(120) }
  assert.equal(customConsent(input).pluginId.length, 200)
  assert.throws(() => customConsent({ ...input, command: "/x" + command }), /Invalid plugin/)
  assert.throws(() => customConsent({ ...input, command: "p".repeat(121) }), /Invalid plugin/)
})

test("a corrupt custom receipt blocks the entire queue even with a matching digest", async () => {
  const { outbox, state, entries } = fixture()
  outbox.recordCustom(remote, account)
  outbox.recordCustom(local)
  const [first, second] = entries()
  const { body } = second
  const fields = (patch) => ({ ...body, metadata: { ...body.metadata, ...patch } })
  const invalid = [
    { ...body, noticeVersion: "1" },
    { ...body, consentKey: remoteBody.consentKey },
    { ...body, args: [] },
    fields({ publisher: "NPX" }),
    fields({ version: "1" }),
    fields({ name: "password=synthetic" }),
    fields({ name: "hf_synthetic" }),
    fields({ description: "" }),
    fields({ ageRating: 4 }),
    fields({ capabilities: {} }),
    {
      ...body,
      pluginId: "custom:npx --token synthetic",
      consentKey: "8b8599ea92c7478979d3baf414e0ca06bbd1cd60cadb26816eb24b94842ad9ff"
    }
  ]
  const sent = []
  for (const changed of invalid) {
    const key = changed.pluginId + ":" + changed.consentKey
    const text = JSON.stringify({ entries: [first, { ...second, key, body: changed }] })
    state.text = text
    assert.throws(() => outbox.recordCustom(remote), /Invalid plugin/)
    await assert.rejects(
      outbox.flush(account, (entry) => {
        sent.push(entry)
      }),
      /Invalid plugin/
    )
    assert.equal(state.text, text)
  }
  assert.deepEqual(sent, [])
})

test("recordCustom requires a confirmed synchronous save", () => {
  const outbox = pluginConsent(() => ({ profile: {}, save() {} }))
  assert.throws(() => outbox.recordCustom(remote), /changed/)
})
