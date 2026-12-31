import { randomUUID } from "node:crypto"

import { botConfig } from "./bot-config.mjs"
import { botCreation } from "./bot-create.mjs"
import { botEdit } from "./bot-edit.mjs"
import { botLooks } from "./bot-looks.mjs"

const route = "@bot-form"
const prefix = route + ":"

export function botSetup({ info, get, post, write, directory }) {
  let editor
  let busy = false

  async function open(fork, look) {
    const looks = botLooks(await get("bot-mascots"))
    const key = randomUUID()
    const models = botConfig(get)
    const creation = botCreation({ info, get, post, fork })
    const picture = await artwork(looks, look ?? looks.initial, "portrait")
    editor = { key, models, looks, creation, fork }
    discover(editor, models.choices())
    return { key, ...picture, enabled: typeof post === "function" }
  }

  async function create(current, request, transfer) {
    if (!post || current.task) fail()
    exact(request, ["name", "look", "harness", "model", "effort", "parameters"])
    const { look, ...fields } = request
    const input = { ...fields, mascot: mascot(look) }
    const expected = await current.creation.create(
      current.key,
      input,
      async (draft) => {
        const options = botLooks(await get("bot-mascots"))
        const appearance = options.validate(draft.mascot)
        const configSelections = await current.models.configuration(draft)
        return { configSelections, mascot: appearance, account: current.models.selectedAccount }
      },
      transfer
    )
    current.committed = true
    return directory.created(expected, current.creation.verify)
  }

  async function handle({ op, key, ...fields }) {
    if (op === "section") {
      exact(fields, ["request"])
      if (editor || !write || !directory.section) fail()
      return directory.section(key, fields.request, write)
    }
    if (op === "remove") {
      exact(fields, ["id", "name", "archived"])
      if (!write || editor || fields.archived !== false) fail()
      return directory.remove({ key, ...fields }, write)
    }
    if (op === "archive") {
      exact(fields, ["id", "name", "archived"])
      if (!write || editor) fail()
      return directory.archive({ key, ...fields }, write)
    }
    if (op === "open") {
      exact(fields, [])
      if (key !== undefined || editor?.uncertain) fail()
      editor = undefined
      return open()
    }
    if (op === "edit") {
      exact(fields, ["id", "scope"])
      if (key !== undefined || editor?.uncertain || !write) fail()
      editor = undefined
      const edit = await botEdit({ ...fields, directory, write, get, info })
      const [picture, config] = await Promise.all([
        artwork(edit.looks, edit.look, "portrait"),
        edit.session.load(true).catch(() => undefined)
      ])
      editor = { key: randomUUID(), edit, looks: edit.looks }
      return {
        key: editor.key,
        enabled: true,
        name: edit.name,
        ...(config && { config }),
        selected_bot: fields.id,
        ...picture
      }
    }
    const current = editor
    if (!current || key !== current.key) fail()
    if (op === "close") {
      exact(fields, [])
      editor = undefined
      return { key }
    }
    if (current.edit && op === "update") {
      exact(fields, ["request"])
      exact(fields.request, ["name", "look"])
      try {
        const result = await current.edit.save(fields.request.name, mascot(fields.request.look))
        current.uncertain = true
        return { key, ...result }
      } catch {
        current.uncertain = current.edit.pending()
        fail()
      }
    }
    if (current.edit && !current.uncertain && op === "session-options") {
      exact(fields, [])
      return { key, config: await current.edit.session.load() }
    }
    if (current.edit && !current.uncertain && op === "session-choice") {
      exact(fields, ["ticket", "field", "value"])
      return { key, config: await current.edit.session.change(fields) }
    }
    if (current.edit && !current.uncertain && op === "projects") {
      exact(fields, [])
      return { key, bot_projects: await current.edit.projects.list() }
    }
    if (current.edit && !current.uncertain && op === "start-fork") {
      exact(fields, [])
      if (!post) fail()
      const fork = await current.edit.projects.forkSource()
      const draft = await open(fork, current.edit.look)
      return {
        ...draft,
        name: fork.name + " (fork)",
        selected_bot: fork.id,
        fork_projects: fork.count
      }
    }
    if (current.edit && !current.uncertain && (op === "add-project" || op === "remove-project")) {
      exact(fields, ["token"])
      const result = await current.edit.projects.change(fields.token, op === "remove-project")
      return { key, bot_projects: result }
    }
    if (current.edit && op !== "look") fail()
    if (op === (current.fork ? "fork" : "create")) {
      exact(fields, current.fork ? ["request", "move_agents"] : ["request"])
      try {
        const result = await create(current, fields.request, fields.move_agents)
        current.uncertain = true
        return { key, ...result }
      } catch (error) {
        if (error?.pending || current.committed) current.uncertain = true
        fail()
      }
    }
    if (current.uncertain) fail()
    if (op === "look") {
      exact(fields, ["part", "look"])
      return { key, ...(await artwork(current.looks, mascot(fields.look), fields.part)) }
    }
    if (op === "poll") {
      exact(fields, [])
      if (!current.task) fail()
      if (!current.task.done) return { key, waiting: true }
      const { catalog } = current.task
      current.task = undefined
      if (!catalog) fail()
      return { key, catalog }
    }
    if (current.task) fail()
    if (op === "select") {
      exact(fields, ["harness", "model"])
      discover(
        current,
        current.models.select(fields).then((selected) => [selected])
      )
    } else if (op === "reload") {
      exact(fields, [])
      discover(current, current.models.choices())
    } else fail()
    return { key, waiting: true }
  }

  return async function botForm(line) {
    if (busy || typeof line !== "string" || !line.startsWith(prefix) || line.length > 65536)
      return { route, ok: false }
    busy = true
    try {
      const request = JSON.parse(line.slice(prefix.length))
      const body = await handle(request)
      return { route, ok: true, ...body }
    } catch {
      return { route, ok: false, ...(editor?.uncertain && { reason: "unconfirmed" }) }
    } finally {
      busy = false
    }
  }
}

function discover(current, loading) {
  const task = { done: false }
  current.task = task
  loading.then(
    (catalog) => Object.assign(task, { done: true, catalog }),
    () => {
      task.done = true
    }
  )
}

function exact(value, keys) {
  if (Object.keys(value).length !== keys.length || !keys.every((key) => Object.hasOwn(value, key)))
    fail()
}

function mascot(look) {
  exact(look, ["color", "hat", "hat_color", "eyewear", "eyewear_color"])
  const { color, hat, hat_color: hatColor, eyewear, eyewear_color: eyewearColor } = look
  return { color, hat, hatColor, eyewear, eyewearColor }
}

async function artwork(looks, input, part) {
  const { look, ...art } = await looks.render(input, part)
  const { color, hat, hatColor: hat_color, eyewear, eyewearColor: eyewear_color } = look
  return { artwork: { look: { color, hat, hat_color, eyewear, eyewear_color }, ...art } }
}

function fail() {
  throw new Error("Bot editor unavailable")
}
