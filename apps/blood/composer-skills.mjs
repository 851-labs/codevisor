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

export function sessionSkills(page) {
  const catalog = page?.skills
  if (!publicSource(catalog) || !publicSource(page) || !page.session) return []
  const { origin, ...session } = page.session
  if (origin !== "codevisor" || !publicSource(session)) return []
  const { invocationPrefix: prefix, skills } = catalog
  if (prefix !== "$" && prefix !== "/") return []
  if (!Array.isArray(skills) || skills.length > 2048) return []
  const blocked = new Set(commands)
  if (catalog.commands !== undefined) {
    if (!Array.isArray(catalog.commands) || catalog.commands.length > 1024) return []
    for (const command of catalog.commands) {
      if (typeof command !== "string") return []
      blocked.add(command.replace(/^\//, "").toLowerCase())
    }
  }
  const choices = new Map()
  for (const skill of skills) {
    if (!publicSource(skill)) continue
    const { name, invocation, description, source } = skill
    if (typeof name !== "string" || name.length > 96 || !skillName.test(name)) continue
    if (!plainText(name.replace(/[.:]/g, " "), 96)) continue
    if (invocation !== prefix + name || (source !== undefined && !sources.has(source))) continue
    const key = name.toLowerCase()
    if (blocked.has(key)) continue
    if (choices.has(key)) {
      choices.delete(key)
      blocked.add(key)
      continue
    }
    choices.set(key, {
      name,
      invocation,
      source: sources.get(source) ?? "",
      hint: plainText(description, 192) ? description : ""
    })
  }
  return [...choices.values()].toSorted((a, b) => a.name.localeCompare(b.name, "en")).slice(0, 128)
}

export function leadingSkill(text, skills) {
  if (typeof text !== "string" || !skills?.length) return undefined
  const word = text.trimStart().split(/\s/, 1)[0]
  return skills.find((skill) => skill.invocation === word)
}
