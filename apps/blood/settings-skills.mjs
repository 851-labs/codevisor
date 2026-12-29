import { posix, win32 } from "node:path"
import { isDeepStrictEqual } from "node:util"

import { record } from "./capability-fields.mjs"
import { cloneUrl } from "./clone-input.mjs"

const pageSize = 200
const lineBytes = 4096
const contentBytes = 128 * 1024
const fieldLimit = 12
const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/
const nameKey = /(?:^|[,{])[ \t]*["']?name["']?[ \t]*:[ \t]*(?:\r?\n[ \t]+)?[^\s#]/m
const descriptionKey = /(?:^|[,{])[ \t]*["']?description["']?[ \t]*:[ \t]*(?:\r?\n[ \t]+)?[^\s#]/m
const order = new Intl.Collator("en", { numeric: true, sensitivity: "base" })
const stale = "Skills have changed. Reopen Skills and try again."
const unverified = "Couldn’t verify the change. Reload Skills before trying again."
const badList = "Couldn’t read the list of skills."
const saveFailure = "Couldn’t save the skill. Check its YAML frontmatter."
const badSource = "Enter an HTTPS repository URL from GitHub or GitLab."
const badResults = "Couldn’t read the skills from this source."

export async function skillsPanel({ get, write, info, refresh }) {
  const api = skillsClient({ get, write, info, refresh })
  return load(api)
}

async function load(api) {
  try {
    return library(api, await api.list())
  } catch {
    return {
      title: "Skills",
      groups: [{ title: "Installed Skills", rows: [], note: "Couldn’t load skills." }],
      actions: [{ title: "Retry", run: () => load(api) }]
    }
  }
}

function library(api, list, start = 0) {
  const items = [...list.skills.values()].toSorted((a, b) => order.compare(a.name, b.name))
  const actions = []
  if (api.interactive) {
    actions.push(
      { title: "Add from URL", run: () => sourceForm(api, list, start) },
      { title: "Add Manually", run: () => createForm(api, list, start) }
    )
  }
  return paged({
    title: "Skills",
    heading: "Installed Skills",
    empty: "No skills yet.",
    items,
    start,
    actions,
    row: (skill) => installedRow(api, list, skill, start),
    open: (offset) => library(api, list, offset)
  })
}

function paged({ title, heading, empty, items, start, actions, row, open, back }) {
  const end = Math.min(start + pageSize, items.length)
  const rows = items.slice(start, end).map(row)
  const group = { title: heading, rows }
  if (!items.length) group.note = empty
  if (items.length > pageSize) group.note = `${start + 1}–${end} of ${items.length}`
  if (end < items.length) actions.push({ title: "More", run: () => open(end) })
  if (start) back = () => open(start - pageSize)
  return { title, groups: [group], actions, ...(back && { back }) }
}

function installedRow(api, list, skill, start) {
  const title = label(skill.name, 180) || "Skill with hidden name"
  const actions = [
    {
      title: api.interactive ? "Edit" : "View",
      run: () => editor(api, list, skill, start)
    }
  ]
  if (api.interactive) {
    actions.push({
      title: "Remove",
      destructive: true,
      confirm: `Remove “${title}” and its supporting files from every device?`,
      change: api.change(async () => {
        await checkSkill(api, list, skill)
        const updated = await api.remove(skill)
        if (updated.dir !== list.dir || updated.skills.has(skill.directoryName))
          throw new Error(unverified)
        return library(api, updated)
      })
    })
  }
  const detail = skill.invalid ? "Invalid SKILL.md" : label(skill.description, 512)
  return { title, detail, symbol: "book", actions }
}

async function checkSkill(api, list, skill) {
  const current = await api.list()
  if (
    current.dir !== list.dir ||
    !isDeepStrictEqual(current.skills.get(skill.directoryName), skill)
  )
    throw new Error(stale)
}

async function editor(api, list, skill, start) {
  const original = await api.content(skill)
  const fields = contentFields(original)
  const actions = []
  if (api.interactive) {
    actions.push({
      title: "Save",
      confirm: "Replace this skill’s instructions on every device?",
      change: api.change(async (values) => {
        const content = editedContent(values, fields)
        if (content === original) throw new Error("Make a change before saving.")
        await checkSkill(api, list, skill)
        if ((await api.content(skill)) !== original) throw new Error(stale)

        const updated = await api.save(skill, content)
        const saved = updated.skills.get(skill.directoryName)
        if (updated.dir !== list.dir || !saved || saved.invalid) throw new Error(unverified)
        if ((await api.content(skill)) !== content) throw new Error(unverified)
        return library(api, updated)
      })
    })
  }
  return {
    title: label(skill.name, 120) || "Skill",
    groups: [],
    fields,
    actions,
    note: api.interactive
      ? "Include a name and description in the YAML frontmatter."
      : "View only.",
    back: () => library(api, list, start)
  }
}

function contentFields(content) {
  const fields = []
  const bytes = Buffer.from(content)
  if (bytes.length > contentBytes * fieldLimit) throw new Error("This skill is too large to view.")
  let start = 0
  do {
    let end = Math.min(start + contentBytes, bytes.length)
    while ((bytes[end] & 0xc0) === 0x80) end--
    const index = fields.length + 1
    if (index > fieldLimit) throw new Error("This skill is too large to view.")
    fields.push({
      key: index === 1 ? "content" : `content${index}`,
      title: bytes.length <= contentBytes ? "SKILL.md" : `SKILL.md · Part ${index}`,
      multiline: true,
      value: bytes.toString("utf8", start, end)
    })
    start = end
  } while (start < bytes.length)
  return fields
}

function editedContent(values, fields) {
  const content = fields.map(({ key }) => input(values, key, true)).join("")
  const header = frontmatter.exec(content)?.[1]
  if (!header || !nameKey.test(header) || !descriptionKey.test(header))
    throw new Error("Include a name and description between the opening and closing --- lines.")
  return content
}

function createForm(api, list, start) {
  return {
    title: "New Skill",
    groups: [],
    fields: [
      { key: "name", title: "Name", placeholder: "Deploy checklist", required: true },
      {
        key: "description",
        title: "Description",
        placeholder: "When to use this skill and what it does",
        multiline: true
      },
      {
        key: "content",
        title: "Content",
        placeholder: "Paste instructions or a complete SKILL.md",
        multiline: true
      }
    ],
    actions: [
      {
        title: "Create",
        confirm: "Add this skill to your devices?",
        change: api.change(async (values) => {
          const body = newSkill(values)
          const before = await api.list()
          if (before.dir !== list.dir) throw new Error(stale)
          const updated = await api.create(body)
          const added = additions(before, updated)
          if (added.length !== 1) throw new Error(unverified)
          const created = updated.skills.get(added[0])
          if (created.invalid) throw new Error(unverified)
          if (body.content?.startsWith("---")) {
            if ((await api.content(created)) !== body.content + "\n") throw new Error(unverified)
          } else if (created.name !== body.name) throw new Error(unverified)
          return library(api, updated)
        })
      }
    ],
    back: () => library(api, list, start)
  }
}

function newSkill(values) {
  const name = input(values, "name").trim()
  const description = input(values, "description", true, "").trim()
  const content = input(values, "content", true, "").trim()
  if (!label(name, 180)) throw new Error("Enter a skill name without links or paths.")
  if (content.startsWith("---") && !frontmatter.test(content))
    throw new Error("Check the opening and closing --- lines in the pasted SKILL.md.")
  return { name, description, ...(content && { content }) }
}

function additions(before, updated) {
  if (before.dir !== updated.dir) throw new Error(unverified)
  return [...updated.skills.keys()].filter((id) => !before.skills.has(id))
}

function sourceForm(api, list, start) {
  return {
    title: "Import Skills",
    groups: [],
    note: "Use an HTTPS GitHub or GitLab repository URL. Only choose sources you trust.",
    fields: [{ key: "source", title: "Source", required: true, placeholder: "Repository URL" }],
    actions: [
      {
        title: "Find Skills",
        confirm: "Download this repository to look for skills?",
        change: api.change(async (values) => {
          const source = repository(input(values, "source").trim())
          const candidates = await api.discover(source)
          const available = candidates.filter(
            (item) =>
              !item.alreadyExists && !list.skills.has(item.directoryName) && label(item.name, 180)
          )
          const eligible = new Set(available.map((item) => item.directoryName))
          const back = () => sourceForm(api, list, start)
          return choices({ api, list, source, candidates, eligible, back }, eligible)
        })
      }
    ],
    back: () => library(api, list, start)
  }
}

function repository(source) {
  if (!/^https:\/\/(?:www\.)?(?:github|gitlab)\.com\/[\w.-]+\/[\w./-]+$/.test(source))
    throw new Error(badSource)
  try {
    const parts = cloneUrl(source).replace(/\/$/, "").split("/").slice(3)
    if (
      parts.length < 2 ||
      parts.some((part) => part.startsWith("--") || /^\.{1,3}git$/i.test(part))
    )
      throw new Error(badSource)
    const gitlab = new URL(source).hostname.endsWith("gitlab.com")
    const marker = gitlab ? parts.indexOf("-") : 1
    if (marker < 0) return source
    if (gitlab && (marker < 2 || parts[marker + 1] !== "tree")) throw new Error(badSource)
    const ref = parts[marker + 2]
    if (parts[marker + 1] === "tree" && (!ref || ref.startsWith("-"))) throw new Error(badSource)
    return source
  } catch {
    throw new Error(badSource)
  }
}

function choices(context, selected, start = 0) {
  const { candidates, eligible, back } = context
  const actions = []
  const all = selected.size === eligible.size
  if (eligible.size) {
    actions.push(
      {
        title: all ? "Deselect All" : "Select All",
        run: () => choices(context, all ? new Set() : eligible, start)
      },
      importAction(context, selected)
    )
  }
  return paged({
    title: "Import Skills",
    heading: `Skills Found (${candidates.length})`,
    empty: "No skills found at this source.",
    items: candidates,
    actions,
    start,
    row: (item) => candidateRow(context, selected, start, item),
    open: (offset) => choices(context, selected, offset),
    back
  })
}

function candidateRow(context, selected, start, item) {
  const id = item.directoryName
  const title = label(item.name, 180)
  if (!title) return { title: "Skill with hidden name", value: "Unavailable" }
  const row = { title, detail: label(item.description, 512) }
  if (!context.eligible.has(id)) return { ...row, value: "Already added" }
  const checked = selected.has(id)
  const run = () => {
    const next = new Set(selected)
    if (checked) next.delete(id)
    else next.add(id)
    return choices(context, next, start)
  }
  return { ...row, checked, actions: [{ title: checked ? "Deselect" : "Select", run }] }
}

function importAction({ api, source, list, candidates }, selected) {
  const count = selected.size
  const amount = count === 1 ? "1 Skill" : `${count} Skills`
  return {
    title: `Import ${amount}`,
    disabled: !count,
    confirm: `Install ${amount} from this repository? Only install skills you trust.`,
    change: api.change(async () => {
      if (!count) throw new Error("Choose at least one skill.")
      const before = await api.list()
      const skillNames = [...selected]
      if (before.dir !== list.dir || skillNames.some((id) => before.skills.has(id)))
        throw new Error(stale)
      const updated = await api.install({ source, skillNames })
      const expected = candidates.filter((item) => selected.has(item.directoryName))
      const matches = expected.every(({ directoryName, name, description }) => {
        const skill = updated.skills.get(directoryName)
        return skill?.name === name && skill.description === description
      })
      if (additions(before, updated).length !== count || !matches)
        throw new Error(
          "The imported skills differ from the selection. Reload Skills to review them."
        )
      return library(api, updated)
    })
  }
}

function input(values, key, multiline = false, fallback) {
  if (!record(values)) throw new Error("Check the form fields.")
  const value = Object.hasOwn(values, key) ? values[key] : fallback
  const limit = multiline ? contentBytes : lineBytes
  if (!validText(value) || Buffer.byteLength(value) > limit)
    throw new Error("Check the field contents and length.")
  if (!multiline && /[\r\n\t\p{Zl}\p{Zp}]/u.test(value)) throw new Error("Use a single line.")
  return value
}

function validText(text) {
  return typeof text === "string" && text.isWellFormed() && !/(?![\r\n\t])\p{Cc}/u.test(text)
}

function label(text, limit) {
  if (!text) return ""
  const line = text.replace(/\s+/gu, " ").trim()
  if (/[\\/<>\p{Bidi_Control}]|(?:^|\s)--\w|\b(?:bearer|basic)\s+\S/iu.test(line)) return ""
  if (/(?:token|key|password|secret|authorization|cookie)["']?\s*[:=]/i.test(line)) return ""
  if (/\b(?:gh[pousr]_|github_pat_|glpat-|xox[abprs]-|sk-|npm_|eyJ[\w-]+\.)[\w-]+/i.test(line))
    return ""
  if (line.length <= limit) return line
  return line.slice(0, limit - 1).toWellFormed() + "…"
}

function skillsClient({ get, write, info, refresh }) {
  const { id, machineId, kind, version } = info ?? {}
  let busy = false

  function change(action) {
    return async (values) => {
      if (busy) throw new Error("A skill change is already in progress.")
      busy = true
      try {
        return await action(values)
      } finally {
        busy = false
      }
    }
  }

  function checkServer() {
    if (
      info?.id !== id ||
      info?.machineId !== machineId ||
      info?.kind !== kind ||
      info?.version !== version
    )
      throw new Error(stale)
    if (kind !== undefined && kind !== "local") throw new Error(stale)
  }

  async function request(call, message) {
    checkServer()
    let result
    try {
      result = await call()
    } catch {
      throw new Error(message)
    }
    checkServer()
    return result
  }

  async function mutate(method, path, body, status, message) {
    const result = await request(() => write(method, path, body, status), message)
    try {
      refresh()
    } catch {
      throw new Error(unverified)
    }
    return parseList(result, unverified)
  }

  return {
    interactive: typeof write === "function",
    change,
    list: async () => parseList(await request(() => get("skills"), badList), badList),
    content: async (skill) => {
      const message = "Couldn’t read this skill. Reopen Skills and try again."
      const result = await request(() => get(skillPath(skill)), message)
      if (!record(result) || !validText(result.content)) throw new Error(message)
      return result.content
    },
    save: (skill, content) => mutate("PUT", skillPath(skill), { content }, 200, saveFailure),
    remove: (skill) =>
      mutate("DELETE", skillPath(skill), undefined, 200, "Couldn’t remove the skill."),
    create: (body) =>
      mutate("POST", "skills", body, 201, "Couldn’t create the skill. Check its name and content."),
    discover: async (source) => {
      const result = await request(
        () => write("POST", "skills/discover-remote", { source }, 200),
        "Couldn’t find skills. Check the repository URL and try again."
      )
      return parseCandidates(result)
    },
    install: (body) =>
      mutate("POST", "skills/import-remote", body, 201, "Couldn’t import the selected skills.")
  }
}

function skillPath(skill) {
  return "skills/" + encodeURIComponent(skill.directoryName)
}

function parseList(result, message) {
  if (!record(result) || !validText(result.dir) || !Array.isArray(result.skills))
    throw new Error(message)
  const { dir } = result
  const paths = posix.isAbsolute(dir) ? posix : win32
  if (!paths.isAbsolute(dir) || paths.normalize(dir) !== dir) throw new Error(message)
  const skills = new Map()
  for (const item of result.skills) {
    const skill = metadata(item, message)
    const { directoryName } = skill
    if (item.path !== paths.join(dir, directoryName) || skills.has(directoryName))
      throw new Error(message)
    if (item.invalid !== undefined && typeof item.invalid !== "boolean") throw new Error(message)
    skills.set(directoryName, { ...skill, invalid: item.invalid === true })
  }
  return { dir, skills }
}

function metadata(item, message) {
  if (!record(item)) throw new Error(message)
  const { name, description, directoryName } = item
  if (!validText(name) || !name.trim()) throw new Error(message)
  if (description !== undefined && !validText(description)) throw new Error(message)
  if (
    !validText(directoryName) ||
    !directoryName.trim() ||
    directoryName.startsWith(".") ||
    /[\\/\p{Cc}]/u.test(directoryName) ||
    Buffer.byteLength(directoryName) > 1024
  )
    throw new Error(message)
  return { name, description, directoryName }
}

function parseCandidates(result) {
  if (!record(result) || !Array.isArray(result.skills)) throw new Error(badResults)
  const seen = new Set()
  return result.skills.map((item) => {
    const skill = metadata(item, badResults)
    const id = skill.directoryName
    if (!/^[a-z0-9_][a-z0-9_.-]{0,254}$/.test(id) || seen.has(id)) throw new Error(badResults)
    if (typeof item.alreadyExists !== "boolean") throw new Error(badResults)
    seen.add(id)
    return { ...skill, alreadyExists: item.alreadyExists }
  })
}
