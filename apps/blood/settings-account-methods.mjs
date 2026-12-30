import { plainText } from "./question-fields.mjs"
import { validId } from "./records.mjs"

const apiKey = { id: "apiKey", kind: "apiKey", title: "API Key…", result: "complete" }
const sensitiveParameter =
  /^(?:(?:access|refresh|id)?token|apikey|clientsecret|password|devicecode|authorization|code)$/i
const supported = new Map([
  [
    "codex",
    [
      webMethod("chatgpt", "browser", "auth.openai.com/oauth/authorize"),
      webMethod("chatgptDeviceCode", "deviceCode", "auth.openai.com/codex/device"),
      apiKey
    ]
  ],
  [
    "claude-code",
    [
      webMethod(
        "claude-login",
        "pasteCode",
        "claude.ai/oauth/authorize",
        "platform.claude.com/oauth/authorize",
        "console.anthropic.com/oauth/authorize"
      ),
      apiKey
    ]
  ],
  [
    "antigravity",
    [
      webMethod(
        "google",
        "pasteCode",
        "accounts.google.com/o/oauth2/auth",
        "accounts.google.com/o/oauth2/v2/auth"
      ),
      apiKey
    ]
  ],
  [
    "muse-code",
    [
      webMethod(
        "deviceCode",
        "deviceCode",
        "dev.meta.ai",
        "dev.meta.ai/device",
        "meta.ai/device",
        "dev.meta.ai/activate"
      ),
      apiKey
    ]
  ],
  [
    "cursor",
    [
      webMethod(
        "cursor-login",
        "browser",
        "cursor.com/login",
        "cursor.com/loginDeepControl",
        "cursor.com/cli/login",
        "www.cursor.com/login",
        "www.cursor.com/loginDeepControl"
      )
    ]
  ],
  ["grok-build", [webMethod("grok.com", "deviceCode", "auth.x.ai/device"), apiKey]]
])

export function loginMethods(id, advertised) {
  if (!Array.isArray(advertised) || !advertised.length || !advertised.every(validMethod))
    return undefined
  return (supported.get(id) ?? []).filter((method) => {
    const matches = advertised.filter((entry) => entry.id.toLowerCase() === method.id.toLowerCase())
    if (matches.length !== 1) return false
    const [entry] = matches
    return entry.id === method.id && entry.kind === method.kind
  })
}

function validMethod(entry) {
  return (
    typeof entry?.id === "string" &&
    !!entry.id.trim() &&
    typeof entry.name === "string" &&
    !!entry.name.trim() &&
    ["browser", "deviceCode", "apiKey", "agent", "terminal"].includes(entry.kind)
  )
}

export function loginFlow(receipt, accountId, method) {
  if (receipt?.accountId !== accountId || !validId(receipt.id)) throw new Error()
  const { id, kind } = receipt
  if (kind === "complete") return { id, kind }
  if (kind !== method.result) throw new Error()
  const device = kind === "deviceCode"
  const url = loginUrl(method.pages, device ? receipt.verificationUrl : receipt.url)
  if (!url || (device && !copyableCode(receipt))) return { id, kind: "unsupported" }
  if (device) return { id, kind, url, userCode: receipt.userCode }
  return { id, kind, url }
}

export function secretValue(value) {
  if (typeof value !== "string" || value.length > 4096 || /[\r\n]/.test(value)) return undefined
  const trimmed = value.trim()
  return /^[!-~]+$/.test(trimmed) ? trimmed : undefined
}

function webMethod(id, result, ...pages) {
  const device = result === "deviceCode"
  const kind = device ? "deviceCode" : "browser"
  const title = device ? "Device Code" : "Browser"
  return { id, kind, title, result, pages }
}

function loginUrl(pages, value) {
  if (typeof value !== "string" || !/^https:\/\/[!-~]{1,8184}$/.test(value) || /[\\#]/.test(value))
    return undefined
  const url = URL.parse(value)
  if (!url || url.username || url.password || url.port) return undefined
  if (value !== url.href && value !== url.origin) return undefined
  const path = url.hostname + url.pathname.replace(/\/$/, "")
  if (!pages.includes(path)) return undefined
  for (const key of url.searchParams.keys()) {
    if (sensitiveParameter.test(key.replaceAll(/[-_]/g, ""))) return undefined
  }
  return url.href
}

function copyableCode({ userCode, accountId, id }) {
  if (
    !plainText(userCode, 16) ||
    userCode.length < 4 ||
    !/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(userCode)
  )
    return false
  return ![accountId, id].some((key) => userCode.includes(key.toUpperCase()))
}
