import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { dirname, join } from "node:path"

const version = process.env["STAND_IN_OPENCODE_VERSION"] ?? "99.0.0"
const isOld = version.startsWith("1.")
const home = process.env["HOME"] ?? ""
const data = process.env["XDG_DATA_HOME"] ?? join(home, ".local/share")
const password = isOld ? process.env["OPENCODE_SERVER_PASSWORD"] : process.env["OPENCODE_PASSWORD"]
const authFile = join(data, "opencode/auth.json")
const vaultFile = join(data, "opencode/vault.json")

const load = (path, fallback) =>
  existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : fallback
const save = (path, value) => {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, JSON.stringify(value))
}

const grant = load(join(home, "opencode-grant.json"), undefined)

let codes = []
let looks = 0

const integrations = () => {
  const vault = load(vaultFile, [])
  const connected = (id) => vault.filter((entry) => entry.integrationID === id)
  return [
    {
      id: "zeta",
      name: "Zeta",
      methods: [
        {
          type: "key",
          label: "API key",
          form: [
            {
              key: "region",
              title: "Region",
              type: "string",
              options: [{ value: "eu", label: "Europe" }]
            },
            {
              key: "tier",
              type: "integer",
              default: 2,
              when: [{ key: "region", op: "eq", value: "eu" }]
            },
            { key: "secret", type: "string", hidden: true }
          ]
        }
      ],
      connections: connected("zeta").map(() => ({ type: "credential", method: "key" }))
    },
    {
      id: "acme",
      name: "Acme",
      methods: [{ type: "oauth", id: "browser", label: "Acme account" }],
      connections: connected("acme").map(() => ({ type: "credential", method: "oauth" }))
    },
    {
      id: "claude-agent",
      name: "Claude Agent",
      methods: [{ type: "external", id: "claude-login" }],
      connections: [{ type: "credential", method: "external" }]
    },
    { id: "quiet", methods: [] },
    ...(grant === undefined
      ? []
      : [
          {
            id: "openai",
            name: "OpenAI",
            methods: [{ type: "oauth", id: "browser", label: "ChatGPT" }]
          }
        ])
  ]
}

const keep = (entry) =>
  save(vaultFile, [...load(vaultFile, []), { id: `credential-${entry.integrationID}`, ...entry }])

const grantRoutes = {
  "POST /api/credential": (body) =>
    save(vaultFile, [...load(vaultFile, []).filter(({ id }) => id !== body.id), body]),
  "DELETE /api/credential/codevisor-openai": () =>
    save(
      vaultFile,
      load(vaultFile, []).filter(({ id }) => id !== "codevisor-openai")
    ),
  "POST /api/integration/openai/connect/oauth": () => ({
    data: {
      attemptID: "attempt-2",
      url: "https://auth.example/openai",
      instructions: "",
      mode: "auto"
    }
  }),
  "GET /api/integration/openai/connect/oauth/attempt-2": () => {
    keep({
      integrationID: "openai",
      active: true,
      value: { type: "oauth", methodID: "browser", ...grant }
    })
    return { data: { status: "complete" } }
  }
}

const currentRoutes = {
  ...grantRoutes,
  "GET /api/info": () => ({}),
  "GET /api/plugin": () => ({ data: [{ id: "core" }] }),
  "GET /api/integration": () => ({ data: integrations() }),
  "GET /api/credential": () => ({ data: load(vaultFile, []) }),
  "DELETE /api/credential/credential-zeta": () =>
    save(
      vaultFile,
      load(vaultFile, []).filter((entry) => entry.integrationID !== "zeta")
    ),
  "POST /api/integration/zeta/connect/key": (body) => keep({ integrationID: "zeta", ...body }),
  "POST /api/integration/acme/connect/oauth": () => ({
    data: {
      attemptID: "attempt-1",
      url: "https://acme.example/sign-in",
      instructions: "Paste the code",
      mode: "code"
    }
  }),
  "GET /api/integration/acme/connect/oauth/attempt-1": () => {
    looks += 1
    if (!codes.includes("good")) return { data: { status: "pending" } }
    keep({ integrationID: "acme" })
    return { data: { status: "complete" } }
  },
  "POST /api/integration/acme/connect/oauth/attempt-1/complete": ({ code }) => {
    if (code !== "good") throw new Error("That code is wrong")
    codes.push(code)
  }
}

const oldRoutes = {
  "GET /provider": () => ({
    all: [
      { id: "zeta", name: "Zeta" },
      { id: "acme", name: "Acme" },
      ...(grant === undefined ? [] : [{ id: "openai", name: "OpenAI" }])
    ]
  }),
  "POST /provider/openai/oauth/authorize": () => ({
    url: "https://auth.example/openai",
    method: "auto",
    instructions: ""
  }),
  "POST /provider/openai/oauth/callback": () =>
    save(authFile, { ...load(authFile, {}), openai: { type: "oauth", ...grant } }),
  "GET /provider/auth": () => ({
    ...(grant === undefined ? {} : { openai: [{ type: "oauth", label: "ChatGPT" }] }),
    acme: [
      { type: "oauth", label: "Acme account" },
      { type: "api", label: "Key", prompts: [{ type: "text", key: "team", message: "Team" }] }
    ]
  }),
  "PUT /auth/acme": (body) => save(authFile, { ...load(authFile, {}), acme: body }),
  "DELETE /auth/acme": () => {
    const { acme: _, ...rest } = load(authFile, {})
    save(authFile, rest)
  },
  "POST /provider/acme/oauth/authorize": () => ({
    url: "https://acme.example/sign-in",
    method: "code",
    instructions: "Paste the code"
  }),
  "POST /provider/acme/oauth/callback": ({ code }) => {
    if (code !== "good") throw new Error("That code is wrong")
    save(authFile, { ...load(authFile, {}), acme: { type: "oauth" } })
  }
}

const routes = isOld ? oldRoutes : currentRoutes

const readBody = async (request) => {
  let text = ""
  for await (const chunk of request) text += chunk
  return text === "" ? {} : JSON.parse(text)
}

const answer = async (request, response) => {
  const expected = `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`
  if (request.headers.authorization !== expected) {
    response.writeHead(401).end("{}")
    return
  }
  const route = routes[`${request.method} ${new URL(request.url, "http://localhost").pathname}`]
  if (route === undefined) {
    response.writeHead(404).end(`{"message":"No route"}`)
    return
  }
  try {
    const result = route(await readBody(request))
    response
      .writeHead(200, { "content-type": "application/json" })
      .end(JSON.stringify(result) ?? "")
  } catch (cause) {
    response.writeHead(400).end(JSON.stringify({ message: cause.message }))
  }
}

const serve = () => {
  const server = createServer((request, response) => void answer(request, response))
  server.listen(0, "127.0.0.1", () => {
    const url = `http://127.0.0.1:${server.address().port}`
    console.log(isOld ? `opencode server listening on ${url}` : JSON.stringify({ url }))
  })
  if (isOld) return
  process.stdin.on("end", () => process.exit(0))
  process.stdin.resume()
}

if (process.argv.includes("--version")) console.log(`opencode v${version}`)
else serve()
