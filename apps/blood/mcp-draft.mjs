const fieldLimit = 12
const fieldBytes = 4096
const credentialParameters = new Set([
  "token",
  "accesstoken",
  "authtoken",
  "bearertoken",
  "refreshtoken",
  "bearer",
  "authorization",
  "apikey",
  "clientsecret",
  "password"
])
const reservedHeaders = new Set([
  "authorization",
  "proxy-authorization",
  "host",
  "content-length",
  "transfer-encoding",
  "connection"
])

export function mcpFields(transport, authType) {
  const http = transport === "http"
  const fields = [
    { key: "name", title: "Name", required: true },
    {
      key: "location",
      title: http ? "Server URL" : "Command",
      placeholder: http ? "https://example.com/mcp" : 'tool --profile "My Profile"',
      required: true
    },
    ...authorizationFields(transport, authType)
  ]

  const prefix = http ? "header" : "env"
  const title = http ? "HTTP header" : "Environment variable"
  for (let index = 1; fields.length + 2 <= fieldLimit; index++) {
    fields.push(
      { key: prefix + "Name" + index, title: title + " " + index },
      { key: prefix + "Value" + index, title: "Value " + index, secret: true }
    )
  }
  return fields
}

export function mcpRequest(transport, authType, values) {
  const fields = mcpFields(transport, authType)
  const draft = readFields(fields, values)
  const name = draft.name.trim()
  if (transport === "stdio") {
    const [command, ...args] = parseCommand(draft.location)
    if (!command?.trim()) invalid()
    const env = entries(draft, "env")
    return { name, transport, command, args, authType: "none", ...(env && { env }) }
  }

  const url = draft.location.trim()
  const headers = entries(draft, "header")
  const auth = authorization(authType, draft)
  validateEndpoint(url, auth, headers)
  return { name, transport, url, ...auth, ...(headers && { headers }) }
}

function invalid() {
  throw new Error("Invalid MCP server configuration")
}

function authorizationFields(transport, authType) {
  if (transport !== "http" && transport !== "stdio") invalid()
  if (authType === "auto" || authType === "none") return []
  if (transport !== "http") invalid()
  if (authType === "bearer")
    return [{ key: "bearerToken", title: "Bearer token", required: true, secret: true }]
  if (authType !== "oauth") invalid()
  return [
    { key: "oauthScope", title: "OAuth scope" },
    { key: "oauthClientId", title: "OAuth client ID", secret: true },
    { key: "oauthClientSecret", title: "OAuth client secret", secret: true }
  ]
}

function readFields(fields, values) {
  if (!values || typeof values !== "object" || Array.isArray(values)) invalid()
  const draft = Object.create(null)
  for (const { key, required } of fields) {
    const value = Object.hasOwn(values, key) ? values[key] : ""
    if (
      typeof value !== "string" ||
      !value.isWellFormed() ||
      Buffer.byteLength(value) > fieldBytes ||
      /[\p{Cc}\p{Zl}\p{Zp}]/u.test(value.replaceAll("\t", "")) ||
      (required && !value.trim())
    )
      invalid()
    draft[key] = value
  }
  if (Object.keys(values).some((key) => !Object.hasOwn(draft, key))) invalid()
  return draft
}

function authorization(authType, draft) {
  if (authType === "auto") return {}
  if (authType === "none") return { authType }
  if (authType === "bearer") {
    const bearerToken = draft.bearerToken.trim()
    if (!/^[a-zA-Z0-9._~+/-]+=*$/.test(bearerToken)) invalid()
    return { authType, bearerToken }
  }

  const oauthScope = draft.oauthScope.trim()
  const oauthClientId = draft.oauthClientId.trim()
  const { oauthClientSecret } = draft
  if (oauthClientSecret && (!oauthClientId || !oauthClientSecret.trim())) invalid()
  return {
    authType,
    ...(oauthScope && { oauthScope }),
    ...(oauthClientId && { oauthClientId }),
    ...(oauthClientSecret && { oauthClientSecret })
  }
}

function validateEndpoint(url, auth, headers) {
  const authority = /^https?:\/\/([^/?#]+)/i.exec(url)?.[1]
  if (!authority || authority.includes("@") || /[\s\\#]/.test(url) || !URL.canParse(url)) invalid()
  const endpoint = new URL(url)
  for (const key of endpoint.searchParams.keys()) {
    if (credentialParameters.has(key.toLowerCase().replaceAll(/[-_]/g, ""))) invalid()
  }
  if (endpoint.protocol === "https:") return

  const host = endpoint.hostname
  const loopback = host === "localhost" || host === "[::1]" || /^127\.\d+\.\d+\.\d+$/.test(host)
  const hasCredentials = auth.bearerToken || auth.oauthClientId || auth.oauthClientSecret || headers
  if (!loopback || hasCredentials) invalid()
}

function entries(draft, prefix) {
  const result = []
  const seen = new Set()
  const http = prefix === "header"
  for (let index = 1; Object.hasOwn(draft, prefix + "Name" + index); index++) {
    const name = draft[prefix + "Name" + index].trim()
    const value = draft[prefix + "Value" + index]
    if (!name && !value) continue
    const key = http ? name.toLowerCase() : name
    if (seen.has(key) || !value.trim() || ["__proto__", "constructor", "prototype"].includes(key))
      invalid()
    if (http) validateHeader(name, value)
    else if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) invalid()
    seen.add(key)
    result.push([name, value])
  }
  if (result.length) return Object.fromEntries(result)
  return undefined
}

function validateHeader(name, value) {
  if (!/^[a-zA-Z0-9!#$%&'*+.^_`|~-]+$/.test(name) || reservedHeaders.has(name.toLowerCase()))
    invalid()
  if (/[^\t\x20-\x7e\x80-\xff]/.test(value)) invalid()
}

function parseCommand(line) {
  const parts = []
  let token
  let quote
  let escaped = false
  for (const character of line) {
    if (escaped) {
      token = (token ?? "") + character
      escaped = false
    } else if (character === "\\" && quote !== "'") {
      escaped = true
    } else if (character === quote) {
      quote = undefined
    } else if (!quote && (character === "'" || character === '"')) {
      quote = character
      token ??= ""
    } else if (!quote && /\s/u.test(character)) {
      if (token !== undefined) parts.push(token)
      token = undefined
    } else {
      token = (token ?? "") + character
    }
  }
  if (escaped || quote) invalid()
  if (token !== undefined) parts.push(token)
  return parts
}
