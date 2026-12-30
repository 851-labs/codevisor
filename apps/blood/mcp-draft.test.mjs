import assert from "node:assert/strict"
import { test } from "node:test"

import { mcpFields, mcpRequest } from "./mcp-draft.mjs"
import { click, load, open } from "./settings-service-fixture.mjs"
import { settingsService } from "./settings-service.mjs"

const error = { name: "Error", message: "Invalid MCP server configuration" }
const url = "https://example.invalid/mcp"
const http = { name: "Example", location: url }
const server = { name: "Example", transport: "http", url }
const stdio = { name: "Example", location: "tool" }

test("Settings presents only empty, protected single-line credential fields", async () => {
  for (const { transport, authType, count, credentials = [] } of [
    { transport: "http", authType: "auto", count: 5 },
    { transport: "http", authType: "none", count: 5 },
    { transport: "http", authType: "bearer", count: 4, credentials: ["bearerToken"] },
    {
      transport: "http",
      authType: "oauth",
      count: 3,
      credentials: ["oauthClientId", "oauthClientSecret"]
    },
    { transport: "stdio", authType: "none", count: 5 },
    { transport: "stdio", authType: "auto", count: 5 }
  ]) {
    const fields = mcpFields(transport, authType)
    const service = settingsService(
      { plugins: () => ({ title: "Add MCP", fields }) },
      { secureFields: true, write: () => {} }
    )
    const panel = await load(service, { ...open, tab: "plugins" })
    const prefix = transport === "http" ? "header" : "env"
    const protectedKeys = Array.from({ length: count }, (_, i) => prefix + "Value" + (i + 1))
    assert.ok(panel.fields.length <= 12)
    assert.deepEqual(
      panel.fields.filter((field) => field.secret).map((field) => field.key),
      [...credentials, ...protectedKeys]
    )
    assert.deepEqual(
      panel.fields.filter((field) => field.required).map((field) => field.key),
      authType === "bearer" ? ["name", "location", "bearerToken"] : ["name", "location"]
    )
    for (const field of panel.fields) {
      assert.equal(field.value, "")
      assert.equal(field.multiline, false)
    }
  }
})

test("a confirmed Settings form creates a bearer body without echoing secrets", async () => {
  const values = {
    ...http,
    bearerToken: "synthetic-token==",
    headerName4: " X-Tenant ",
    headerValue4: "synthetic-header"
  }
  let body
  function change(input) {
    body = mcpRequest("http", "bearer", input)
    return { title: "Saved" }
  }
  const service = settingsService(
    {
      plugins: () => ({
        title: "Add MCP",
        fields: mcpFields("http", "bearer"),
        actions: [{ title: "Add", confirm: "Add server?", change }]
      })
    },
    { secureFields: true, write: () => {} }
  )
  const panel = await load(service, { ...open, tab: "plugins" })
  const fields = panel.fields.map(({ key }) => ({ key, value: values[key] ?? "" }))
  const result = await load(service, click(panel, panel.actions[0].id, { fields, confirmed: true }))
  assert.doesNotMatch(JSON.stringify(result), /synthetic/)
  assert.deepEqual(body, {
    ...server,
    authType: "bearer",
    bearerToken: "synthetic-token==",
    headers: { "X-Tenant": "synthetic-header" }
  })
})

test("automatic detection omits authType and explicit none keeps it", () => {
  assert.deepEqual(
    mcpRequest("http", "auto", { name: " Example ", location: " " + url + " " }),
    server
  )
  assert.deepEqual(mcpRequest("http", "none", http), { ...server, authType: "none" })
})

test("OAuth omits empty options, supports public clients and preserves client secrets", () => {
  const oauth = { ...server, authType: "oauth" }
  assert.deepEqual(mcpRequest("http", "oauth", http), oauth)
  const client = { oauthScope: "read write", oauthClientId: "client" }
  assert.deepEqual(mcpRequest("http", "oauth", { ...http, ...client }), { ...oauth, ...client })
  const oauthClientSecret = " synthetic secret "
  assert.deepEqual(
    mcpRequest("http", "oauth", {
      ...http,
      ...client,
      oauthClientSecret,
      headerName1: "X-One",
      headerValue1: "one",
      headerName3: "X-Two",
      headerValue3: "two"
    }),
    { ...oauth, ...client, oauthClientSecret, headers: { "X-One": "one", "X-Two": "two" } }
  )
  assert.throws(() => mcpRequest("http", "oauth", { ...http, oauthClientSecret }), error)
})

test("only loopback endpoints accept plain HTTP and protected HTTP values require HTTPS", () => {
  for (const host of ["localhost", "127.0.0.1", "127.0.0.2", "[::1]"]) {
    const location = "http://" + host + ":8080/mcp"
    const local = { ...http, location }
    assert.deepEqual(mcpRequest("http", "auto", local), { ...server, url: location })
    assert.throws(() => mcpRequest("http", "bearer", { ...local, bearerToken: "sample" }), error)
    assert.throws(
      () =>
        mcpRequest("http", "oauth", { ...local, oauthClientId: "id", oauthClientSecret: "sample" }),
      error
    )
    assert.throws(
      () => mcpRequest("http", "none", { ...local, headerName1: "X-Key", headerValue1: "sample" }),
      error
    )
  }
})

test("rejects malformed, non-web, credential-bearing and remote plaintext URLs safely", () => {
  for (const location of [
    "https://",
    "https:example.invalid",
    "https:///mcp",
    "https://[invalid",
    "file:///tmp",
    "https://user:private@example.invalid",
    "https://@example.invalid",
    "https://:@example.invalid",
    url + "#private",
    url + "?access%5Ftoken=private",
    url + "?bearerToken=private",
    "http://localhost.example.invalid",
    "http://127.0.0.1.invalid",
    "http://192.168.0.1",
    "http://example.invalid",
    "https://example.invalid\\private",
    "https://example.invalid:70000",
    url + "\nprivate"
  ])
    assert.throws(() => mcpRequest("http", "auto", { ...http, location }), error)
})

test("invalid transport, authorization, unexpected fields and malformed input fail closed", () => {
  for (const [transport, authType] of [
    ["ssh", "none"],
    ["http", "custom"],
    ["stdio", "oauth"],
    ["stdio", "bearer"]
  ]) {
    assert.throws(() => mcpFields(transport, authType), error)
    assert.throws(() => mcpRequest(transport, authType, http), error)
  }
  for (const values of [
    null,
    [],
    {},
    { ...http, name: " " },
    { ...http, name: 7 },
    { ...http, name: "é".repeat(2049) },
    { ...http, location: "\ud800" },
    { ...http, name: "a\0b" },
    { ...http, bearerToken: "private" },
    { ...http, envName1: "KEY" },
    { ...http, headerValue6: "private" },
    { ...http, enabled: false }
  ])
    assert.throws(() => mcpRequest("http", "auto", values), error)
  for (const bearerToken of ["", " ", "Bearer private", "private\r\n", "a b", "private\u2028"]) {
    assert.throws(() => mcpRequest("http", "bearer", { ...http, bearerToken }), error)
  }
})

test("requires complete, unique header pairs and rejects invalid or reserved headers", () => {
  const first = { ...http, headerName1: "X-Key", headerValue1: "synthetic" }
  for (const headerName2 of [
    "",
    " X-key ",
    "Bad Name",
    "a:b",
    "__proto__",
    "Authorization",
    "Host",
    "Content-Length"
  ]) {
    assert.throws(
      () => mcpRequest("http", "none", { ...first, headerName2, headerValue2: "private" }),
      error
    )
  }
  for (const headerValue1 of ["", "private\rX: injected", "private\n", "🍤"]) {
    assert.throws(() => mcpRequest("http", "none", { ...first, headerValue1 }), error)
  }
})

test("stdio decodes Swift command fragments, escapes and empty arguments without expansion", () => {
  const location = String.raw`  "/path with spaces/tool"  pre' single'" double"post 'a\b' "a\b" '' "" escaped\ value 'it'"'"'s' \" $HOME * | ; `
  assert.deepEqual(mcpRequest("stdio", "auto", { ...stdio, location }), {
    name: "Example",
    transport: "stdio",
    authType: "none",
    command: "/path with spaces/tool",
    args: [
      "pre single doublepost",
      "a\\b",
      "ab",
      "",
      "",
      "escaped value",
      "it's",
      '"',
      "$HOME",
      "*",
      "|",
      ";"
    ]
  })
})

test("stdio preserves case-sensitive environment values and emits an empty argument array", () => {
  assert.deepEqual(
    mcpRequest("stdio", "none", {
      ...stdio,
      envName1: " KEY ",
      envValue1: " a=b ",
      envName5: "key",
      envValue5: "🍤"
    }),
    {
      name: "Example",
      transport: "stdio",
      command: "tool",
      args: [],
      authType: "none",
      env: { KEY: " a=b ", key: "🍤" }
    }
  )
})

test("stdio rejects missing executables, unfinished quotes or escapes, and invalid environment pairs", () => {
  for (const location of [
    " ",
    "'' arg",
    "' '",
    "tool 'unfinished",
    'tool "unfinished',
    "tool \\",
    'tool "unfinished\\',
    "tool\0arg"
  ]) {
    assert.throws(() => mcpRequest("stdio", "none", { ...stdio, location }), error)
  }
  const first = { ...stdio, envName1: "KEY", envValue1: "synthetic" }
  for (const envName2 of ["", " KEY", "A=B", "2BAD", "a-b", "__proto__"]) {
    assert.throws(
      () => mcpRequest("stdio", "none", { ...first, envName2, envValue2: "private" }),
      error
    )
  }
  assert.throws(() => mcpRequest("stdio", "none", { ...stdio, envName1: "KEY" }), error)
})
