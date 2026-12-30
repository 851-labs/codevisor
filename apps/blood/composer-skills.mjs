import { isDeepStrictEqual } from "node:util"

import { publicSource } from "./conversation-visibility.mjs"
import { plainText } from "./question-fields.mjs"

const sources = new Map([
  ["builtin", "Built-in"],
  ["project", "Project"],
  ["user", "Personal"],
  ["plugin", "Plugin"],
  ["codevisor", "Codevisor"]
])
const commands = new Set(["plan", "fork", "goal", "persistent", "compact", "clear", "help", "exit"])
const skillName = /^[a-z0-9][a-z0-9_-]*(?:[.:][a-z0-9][a-z0-9_-]*)*$/i
const maxSkills = 2048
const maxName = 96
const maxHint = 192
const replyBudget = 479 * 1024
const nameOrder = new Intl.Collator("en", { sensitivity: "accent" })

export async function projectSkills(get, route) {
  const response = await get(projectPath(route), AbortSignal.timeout(1800))
  if (!publicSource(response) || !skillList(response.skills)) throw new Error("Skills unavailable")
  return response.skills.flatMap((entry) => {
    if (!projectEntry(entry) || typeof entry.builtin !== "boolean") return []
    if (entry.invocation !== undefined) return []
    return [{ name: entry.name, description: safeHint(entry.description), source: "codevisor" }]
  })
}

export function catalogSkills(catalog, extra = [], harness) {
  return choices(catalog, extra, false, harness)
}

export function sessionSkills(page, extra = []) {
  if (!publicSource(page) || !page.session || Array.isArray(page.session)) return []
  const { origin, ...session } = page.session
  if (origin !== "codevisor" || !publicSource(session)) return []
  return choices(page.skills, extra, true, session.harnessId)
}

export function leadingSkill(text, skills) {
  if (typeof text !== "string" || !skills?.length) return undefined
  const word = text.trimStart().split(/\s/, 1)[0]
  return skills.find((skill) => skill.invocation === word)
}

export async function refreshPromptSkill(entry, page, lookup) {
  const text = entry.input.text
  const skill = leadingSkill(text, entry.skills)
  if (!skill || leadingSkill(text, sessionSkills(page))) return
  const fresh = await lookup(entry.route)
  if (!isDeepStrictEqual(skill, leadingSkill(text, sessionSkills(page, fresh))))
    throw new Error("Project skill changed")
}

function projectPath(route) {
  if (!route?.projectId) return "composer-skills"
  const query = new URLSearchParams({ projectId: route.projectId })
  if (route.id) query.set("sessionId", route.id)
  return "composer-skills?" + query
}

function skillList(skills) {
  return Array.isArray(skills) && skills.length <= maxSkills
}

function validName(name) {
  return (
    typeof name === "string" &&
    name.length <= maxName &&
    skillName.test(name) &&
    plainText(name.replace(/[.:]/g, " "), maxName)
  )
}

function safeHint(description) {
  return plainText(description, maxHint) ? description : ""
}

function choices(catalog = { skills: [], invocationPrefix: "/" }, extra, includeCommands, harness) {
  if (!publicSource(catalog) || !skillList(catalog.skills) || !skillList(extra)) return []
  const { invocationPrefix: prefix, skills } = catalog
  if (prefix !== "$" && prefix !== "/") return []
  const blocked = blockedCommands(catalog.commands)
  if (!blocked) return []

  const muse = harness === "muse-code"
  const native = nativeChoices(
    skills,
    prefix,
    muse ? blockedCommands(catalog.commands, true) : blocked,
    muse
  )
  const additional = projectChoices(extra, prefix, blocked, native.reserved)
  const entries = [...native.entries, ...additional]
  if (includeCommands && catalog.commands?.includes("compact")) {
    entries.unshift({
      name: "compact",
      invocation: "/compact",
      source: "Command",
      command: true,
      hint: "Summarize this chat to free up context."
    })
  }

  return fitReply(entries).toSorted(compareSkills)
}

function blockedCommands(advertised = [], muse = false) {
  if (!Array.isArray(advertised) || advertised.length > 1024) return undefined
  const blocked = new Set(commands)
  if (muse) blocked.delete("plan")
  for (const command of advertised) {
    if (typeof command !== "string") return undefined
    blocked.add(command.replace(/^\//, "").toLowerCase())
  }
  return blocked
}

function nativeChoices(skills, prefix, blocked, muse) {
  const reserved = new Set()
  const entries = []
  for (const skill of skills) {
    const name = skill?.name
    const invocation = skill?.invocation
    if (typeof name === "string" && name.length <= maxName) reserved.add(name.toLowerCase())
    if (typeof invocation !== "string" || !invocation.startsWith(prefix)) continue
    const selector = invocation.slice(1)
    if (selector.length <= maxName) reserved.add(selector.toLowerCase())

    if (!publicSource(skill) || skill.command || !validName(selector)) continue
    if (!validName(name) && !(muse && plainText(name, maxName))) continue
    if (skill.source !== undefined && !sources.has(skill.source)) continue
    if (conflicts(prefix, blocked, name, selector)) continue
    entries.push({
      name,
      invocation,
      source: sources.get(skill.source) ?? "",
      hint: safeHint(skill.description)
    })
  }
  return { reserved, entries: unambiguous(entries) }
}

function projectEntry(skill) {
  return (
    publicSource(skill) &&
    !skill.command &&
    (skill.source === undefined || skill.source === "codevisor") &&
    validName(skill.name)
  )
}

function projectChoices(extra, prefix, blocked, reserved) {
  const entries = []
  for (const skill of extra) {
    if (!projectEntry(skill)) continue
    const { name, description } = skill
    if (reserved.has(name.toLowerCase()) || conflicts(prefix, blocked, name, name)) continue
    const invocation = prefix + name
    if (skill.invocation !== undefined && skill.invocation !== invocation) continue
    entries.push({ name, invocation, source: "Codevisor", hint: safeHint(description) })
  }
  return unambiguous(entries)
}

function conflicts(prefix, blocked, name, selector) {
  return prefix === "/" && (blocked.has(name.toLowerCase()) || blocked.has(selector.toLowerCase()))
}

function unambiguous(entries) {
  const seen = new Set()
  const repeated = new Set()
  for (const { name, invocation } of entries) {
    for (const key of [name.toLowerCase(), invocation.toLowerCase()]) {
      if (seen.has(key)) repeated.add(key)
      seen.add(key)
    }
  }
  return entries
    .filter(
      ({ name, invocation }) =>
        !repeated.has(name.toLowerCase()) && !repeated.has(invocation.toLowerCase())
    )
    .toSorted(compareSkills)
}

function compareSkills(a, b) {
  if (a.command !== b.command) return a.command ? -1 : 1
  const order = nameOrder.compare(a.name, b.name)
  if (order !== 0 || a.invocation === b.invocation) return order
  return a.invocation < b.invocation ? -1 : 1
}

function fitReply(entries) {
  let bytes = Buffer.byteLength(JSON.stringify(entries))
  if (bytes <= replyBudget) return entries

  for (let i = entries.length - 1; i >= 0 && bytes > replyBudget; i--) {
    const entry = entries[i]
    bytes -= Buffer.byteLength(JSON.stringify(entry.hint)) - 2
    entry.hint = ""
  }
  while (bytes > replyBudget) bytes -= Buffer.byteLength(JSON.stringify(entries.pop())) + 1
  return entries
}
