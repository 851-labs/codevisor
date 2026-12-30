import { hasHiddenTag } from "./quote-tags.mjs"

const maxIdBytes = 1024
const maxPreviewUnits = 24_000

export function publicText(text) {
  if (typeof text !== "string" || text.length > maxPreviewUnits || !text.isWellFormed())
    return false
  if (/(?!\r\n|[\n\t])\p{Cc}|\p{Bidi_Control}/u.test(text)) return false
  const visible = text
    .normalize("NFKC")
    .replace(/[*_~\x60\\\p{Default_Ignorable_Code_Point}]/gu, "")
    .replace(/%(?:25)*3c|&(?:amp;)*#(?:0*60|x0*3c);?/gi, "<")
  const words = foldText(visible)
  if (hasHiddenTag(words) || /(?:<|&(?:amp;)*lt;)\s*\/?\s*codev\w*$/i.test(words)) return false
  return !sensitive.some((pattern) => pattern.test(words))
}

const reserved = new Set(
  [
    "approval permission exit_plan_mode grok_exit_plan_mode cursor_create_plan",
    "browser_preference computer_use_permissions ios_setup __other__ prototype"
  ]
    .join(" ")
    .split(" ")
)
const protectedRequest =
  /^(?:browser-setup|plugin-setup|ios-install|computer-use|(?:codex-)?plan-approval)(?:$|:)/i
const credentials =
  /pass[\s_-]*(?:word|wd|phrase|code|key)|secret|credential|bearer|token|mnemonic|cookie|elicitation|mcp/i
const secretKey =
  /(?:api|private|access|ssh|recovery|auth|signing|encryption|license|client)[\s_-]*key|(?:seed|recovery|backup)[\s_-]*phrase/i
const secretCode =
  /(?:verification|one[\s_-]*time|recovery|security|device|auth|access|backup|confirmation|login)[\s_-]*code/i
const restricted =
  /(?:^|[^a-z])(?:t?otp|pin|2fa|mfa|setup|permissions?|approvals?|login|pwd|cvv|pat)(?:[^a-z]|$)/i
const auth = /oauth|authorization|authentication|(?:^|[^a-z])(?:auth|jwt)(?:[^a-z]|$)/i
const design =
  /\b(?:auth(?:entication|orization)?|oauth(?: ?2(?:\.0)?)?|jwt)[ _-]+(?:approach|architecture|design|flow|mechanism|method|mode|pattern|protocol|provider|scheme|strategy|style|type)s?\b/gi
const authLabel =
  /^(?:auth(?:entication|orization)?|auth\/jwt|oauth(?: ?2(?:\.0)?)?|jwt)(?: \((?:recommended|default)\))?$/i
const solicitation =
  /\b(?:paste|enter|type|send|share|provide|supply|input|reveal) (?:your |the |an? )?(?:key|code|pin|session|login|jwt|value below)\b/i
const metadata =
  /codevisor(?:[-_]|subagent|skill|execution)|metadata|raw ?(?:input|output)|sessionUpdate|stateRevision|pluginSetup/i
const routing =
  /(?:session|server|machine|tool ?call|question|message|turn|agent|checkout|account|action|request)[\s_-]*id\b/i
const visibility = /\b(?:private|hidden|internal|audience|visibility|confidential|redacted)\b/i
const approval =
  /\b(?:allow|deny|approve|authorize|grant|sign in|log in|set up|request access|enable access)\b/i
const permission =
  /\b(?:(?:may|can) I|want me to) (?:run|execute|access|read|write|edit|delete|install|connect to)\b/i
const plan =
  /\b(?:(?:implement|abandon|accept|reject) (?:the |this )?plan|keep planning|exit plan mode)\b/i
const opaque =
  /[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}|[a-z\d_-]{32,}|\b(?:sk-|AKIA|gh[pousr]_|github_pat_|xox[baprs]-|AIza)[a-z\d_-]+/i
const markup = /(?:^|\n) *(?:[-+] |\d+[.)] |---)|%[\da-f]{2}|&(?! )/i
const link =
  /[\p{L}\d]\.\p{L}|\b[a-z][a-z\d+.-]{0,31}:\S|\b(?:https?|file|mailto|data|javascript|codevisor):/iu
const address = /\blocalhost\b|\b(?:\d{1,3}\.){3}\d{1,3}\b/i
const plain = /^[\p{L}\p{M}\p{N} \n.,!?;:'"“”‘’()+%&–—·。！？、，：；-]+$/u
const products =
  /(?<![\w.-])(?:(?:node|next|nuxt|react|vue|express|nest|three|d3)\.js|(?:asp)?\.net|[cf]#)(?![\w-]|\.\w)/gi
const pairs =
  /\b(?:ci\/cd|ui\/ux|a\/b|i\/o|ios\/android|ios\/macos|client\/server|rest\/graphql|js\/ts|html\/css|[cf]#\/\.net|auth\/jwt|c\/c\+\+)(?!\w)|(?<= )\/(?= )/gi
const underscore = /(?<=[\p{L}\p{N}])_(?=[\p{L}\p{N}])/gu
const developerTerm =
  /(?<![^\s(“‘"'])(?:(?:package|tsconfig)\.json|http\/2|tcp\/ip|--format=(?:json|yaml|csv|text))(?=$|[\s,;!?)”’"']|[.:](?=$|\s))/giu
const invisible = /[\p{C}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/u
const personal = /\b(?:ssn|social[\s_-]*security[\s_-]*(?:number|no)|\d{3}[- ]\d{2}[- ]\d{4})\b/i
const sensitive = [
  personal,
  credentials,
  secretKey,
  secretCode,
  restricted,
  solicitation,
  approval,
  permission,
  plan
]
const unsafeDisplay = [...sensitive, metadata, routing, visibility, opaque, link, address]

export function commandText(value) {
  if (typeof value !== "string" || value.length > 512 || value.trim() !== value) return false
  if (!/^[a-z0-9./_ '":,+()-]+$/i.test(value) || !/[a-z]/i.test(value)) return false
  if (value.includes("...") || value.includes("://")) return false
  const words = value.replace(/["']/g, "").replace(/[._-]/g, " ")
  return (
    publicText(value) &&
    publicText(words) &&
    !auth.test(words) &&
    ![opaque, metadata, routing, address, visibility].some(
      (pattern) => pattern.test(value) || pattern.test(words)
    )
  )
}

export function identifier(value) {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= maxIdBytes &&
    Buffer.byteLength(value) <= maxIdBytes &&
    value.trim() === value &&
    !invisible.test(value) &&
    !hasHiddenTag(value)
  )
}

export function providerId(value) {
  if (!identifier(value) || Object.hasOwn(Object.prototype, value)) return false
  const id = value.normalize("NFKC")
  if (id === "." || id === ".." || reserved.has(id.toLowerCase())) return false
  if (protectedRequest.test(id) || Object.hasOwn(Object.prototype, id)) return false
  if (id.includes("[") || id.includes("]") || /request_user_input_async/i.test(id)) return false
  const words = id.replaceAll("_", " ")
  if (sensitive.some((pattern) => pattern.test(words))) return false
  if (auth.test(words.replace(design, "")) && !/^auth$/i.test(words)) return false
  return !/[<>&\\]|:\/\/|%[\da-f]{2}/i.test(id)
}

export function optionalText(value, limit) {
  return value === undefined || value === "" || questionText(value, limit)
}

function foldText(text) {
  return text.normalize("NFD").replace(/\p{M}/gu, "").replace(/\s+/gu, " ")
}

export function plainText(value, limit, multiline = false) {
  return displayText(value, limit, multiline, false)
}

export function questionText(value, limit, multiline = false) {
  return displayText(value, limit, multiline, true)
}

function displayText(value, limit, multiline, question) {
  if (typeof value !== "string" || !value || value.length > limit) return false
  if (Buffer.byteLength(value) > limit || value !== value.trim() || hasHiddenTag(value))
    return false
  const line = multiline ? value.replaceAll("\n", " ") : value
  if (invisible.test(line)) return false

  const original = value.normalize("NFKC")
  if (markup.test(original) || opaque.test(original) || metadata.test(original)) return false
  const literal = question
    ? original.replace(developerTerm, (term) => term.replace(/[./=]/g, " "))
    : original
  const syntax = literal
    .replace(pairs, "pair")
    .replace(products, "product")
    .replace(underscore, " ")
  if (!plain.test(syntax) || !/[\p{L}\p{N}]/u.test(original)) return false
  const text = literal.replace(products, "product").replace(underscore, " ")
  const words = foldText(text)
  if (auth.test(words.replace(design, "")) && (multiline || !authLabel.test(words))) return false
  return !unsafeDisplay.some((pattern) => pattern.test(words))
}
