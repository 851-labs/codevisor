import { randomUUID } from "node:crypto"
import { isDeepStrictEqual } from "node:util"

import { signInPage } from "./settings-sign-in.mjs"
import { acceptsTarget } from "./settings-target.mjs"

const route = "@settings-panel"
const capacity = 900 * 1024
const no = Object.freeze({ route, ok: false })
const invalid = () => {
  throw new Error("Invalid settings page")
}

function text(value, limit, required = false) {
  if (value === undefined && !required) return ""
  if (
    typeof value !== "string" ||
    !value.isWellFormed() ||
    value.length > limit ||
    value.includes("\0") ||
    (required && !value.trim())
  )
    invalid()
  return value
}

function list(value, limit) {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > limit) invalid()
  return value
}

function fieldValue(value, multiline) {
  const raw = text(value, multiline ? 131072 : 4096)
  if (Buffer.byteLength(raw) > (multiline ? 131072 : 4096) || (!multiline && /[\r\n]/.test(raw)))
    invalid()
  return raw
}

function pageFields(inputs, secureFields) {
  const keys = new Set()
  return list(inputs, 12).map((input) => {
    const key = text(input.key, 64, true)
    if (!/^[a-zA-Z][a-zA-Z0-9_-]*$/.test(key) || keys.has(key)) invalid()
    keys.add(key)
    const multiline = input.multiline === true
    if (input.secret !== undefined && typeof input.secret !== "boolean") invalid()
    const secret = input.secret === true
    if (secret && (!secureFields || multiline || (input.value ?? "") !== "")) invalid()
    return {
      key,
      title: text(input.title, 160, true),
      placeholder: text(input.placeholder, 512),
      value: fieldValue(input.value, multiline),
      ...(secret && { secret }),
      multiline,
      required: input.required === true
    }
  })
}

function prepare(tab, page, editable, secureFields, authEnabled) {
  const commands = new Map()
  let index = 0
  function actions(values, max) {
    return list(values, max).map((button) => {
      const writing = typeof button.change === "function"
      const destructive = button.destructive === true
      let confirm = text(button.confirm, 2048)
      if (writing && !confirm && (tab === "harnesses" || tab === "updates")) {
        confirm =
          "Allow Codevisor to " +
          text(button.title, 80, true).toLowerCase() +
          " on this machine? This can contact harness providers."
      }
      if (destructive && (!writing || !confirm.trim())) invalid()
      const disabled = button.disabled === true || (writing && !editable)
      const login = button.pluginLogin === true
      const cancel = button.authCancel === true
      if (cancel && (page.authPending !== true || !writing || !confirm || tab !== "harnesses"))
        invalid()
      const provider = button.provider
      if (
        provider !== undefined &&
        (tab !== "account" ||
          !secureFields ||
          !writing ||
          disabled ||
          destructive ||
          login ||
          !["apple", "github"].includes(provider))
      )
        invalid()
      if (login && (tab !== "plugins" || !writing || !confirm.trim() || !secureFields || disabled))
        invalid()
      const id = ++index
      if (button.pluginGuide !== undefined) {
        const kind = button.pluginGuide
        if (
          tab !== "plugins" ||
          !editable ||
          !secureFields ||
          button.pluginTerms ||
          writing ||
          button.run ||
          confirm ||
          destructive ||
          disabled ||
          !["password", "google-verify", "google-password", "slack"].includes(kind)
        )
          invalid()
        const manifest = text(button.manifest, 8192, kind === "slack")
        if (
          manifest &&
          (kind !== "slack" || !/^(?:[a-zA-Z0-9_.!~*'()-]|%[\dA-F]{2})+$/.test(manifest))
        )
          invalid()
        return { id, title: text(button.title, 80, true), plugin_guide: kind, manifest }
      }
      if (button.pluginTerms === true) {
        if (tab !== "plugins" || writing || button.run || confirm || destructive || disabled)
          invalid()
        return { id, title: "Plugin Terms", plugin_terms: true }
      }
      if (!disabled) {
        if (writing === (typeof button.run === "function")) invalid()
        commands.set(id, {
          perform: writing ? button.change : button.run,
          writing,
          confirm,
          cancel,
          login,
          provider
        })
      }
      return {
        id,
        title: text(button.title, 80, true),
        confirm,
        destructive,
        disabled,
        ...(cancel && { auth_cancel: true }),
        ...(login && { plugin_login: true }),
        ...(provider && { cloud_provider: provider }),
        ...(writing && { writing })
      }
    })
  }
  let count = 0
  const groups = list(page.groups, 200).map((group) => ({
    title: text(group.title, 256),
    note: text(group.note, 2048),
    rows: list(group.rows, 200).map((row) => {
      if (++count > 240) invalid()
      return {
        title: text(row.title, 512, true),
        value: text(row.value, 1024),
        detail: text(row.detail, 2048),
        ...(row.networkPrivacy === true &&
          tab === "machines" &&
          editable && { network_privacy: true }),
        ...(row.copyMcp === true &&
          tab === "account" &&
          secureFields &&
          editable &&
          row.detail === "https://cloud.codevisor.dev/mcp" && { copy_mcp: true }),
        symbol: text(row.symbol, 128),
        ...(typeof row.checked === "boolean" && { checked: row.checked }),
        actions: actions(row.actions, 3)
      }
    })
  }))
  const back = typeof page.back === "function"
  if (back) commands.set(0, { perform: page.back, writing: false, confirm: "" })
  const panel = {
    tab,
    title: text(page.title, 256, true),
    token: randomUUID(),
    groups,
    back,
    note: text(page.note, 2048),
    fields: pageFields(page.fields, secureFields && editable),
    actions: actions(page.actions, 6)
  }
  if ((tab === "developer" || tab === "privacy") && page.voice_enabled === true)
    panel.voice_enabled = true
  if (tab === "developer" && typeof page.feed_enabled === "boolean")
    panel.feed_enabled = page.feed_enabled
  if (tab === "developer" && page.ios_distribution === true) panel.ios_distribution = true
  if (tab === "deleteProject" && page.impact) panel.impact = page.impact
  const storage = tab === "storage" || tab === "projectLocations"
  if (storage && page.storageProgress !== undefined) {
    const done = page.storageProgress
    if (!Number.isInteger(done) || done < 0 || done > 1000 || page.updating !== true) invalid()
    panel.storage_progress = done
  }
  const signIn = signInPage(page, panel, editable && secureFields && authEnabled, index)
  if (Buffer.byteLength(JSON.stringify(panel)) > capacity) invalid()
  if (signIn) return { panel, commands, ...signIn }
  if (page.browser !== undefined) {
    if (
      tab !== "account" ||
      !editable ||
      !secureFields ||
      !back ||
      typeof page.complete !== "function" ||
      page.handoff !== undefined ||
      page.voice_clip !== undefined ||
      panel.fields.length ||
      panel.actions.length ||
      panel.groups.length
    )
      invalid()
    return { panel, commands, complete: page.complete }
  }
  if (page.handoff !== undefined) {
    if (
      tab !== "plugins" ||
      !editable ||
      !secureFields ||
      !back ||
      panel.fields.length ||
      typeof page.observe !== "function" ||
      panel.actions.length
    )
      invalid()
    panel.watch_ms = 2000
    return { panel, commands, observe: page.observe }
  }
  if (
    (tab === "machines" || tab === "updates" || storage) &&
    back === (tab === "projectLocations") &&
    !panel.fields.length &&
    typeof page.observe === "function"
  ) {
    panel.watch_ms = (tab === "updates" || storage) && page.updating === true ? 2000 : 10000
    return { panel, commands, observe: page.observe }
  }
  return { panel, commands }
}

function formValues(fields, entries, validate) {
  const values = Object.create(null)
  if (fields.length !== entries.length) invalid()
  for (const [i, field] of fields.entries()) {
    const entry = entries[i]
    if (entry?.key !== field.key || typeof entry.value !== "string") invalid()
    const value = fieldValue(entry.value, field.multiline)
    if (field.secret && !validate && value) invalid()
    if (validate && field.required && !value.trim()) invalid()
    values[field.key] = value
  }
  return values
}

export function settingsService(factories, context) {
  const editable = typeof context.write === "function"
  const secure = context.secureFields === true
  const auth = context.authAvailable === true
  let current
  let job
  let pending

  function retainSignIn(task, operation, prior) {
    const latest = operation.then(() => {
      const entry = task.result ?? (task.unchanged ? prior : undefined)
      if (pending === latest && !entry?.pending) pending = undefined
      return entry
    })
    pending = latest
  }

  function start(input) {
    const { token, action, confirmed, fields } = input
    const callback = input.cloud_return !== undefined
    const tab = callback ? "account" : input.tab
    let invoke
    let writing = false
    let login = false
    let provider
    if (callback) {
      if (
        !editable ||
        context.secureFields !== true ||
        Object.keys(input).length !== 2 ||
        !current?.complete ||
        current.panel.tab !== "account" ||
        current.panel.token !== token ||
        typeof input.cloud_return !== "string" ||
        !/^[!-~]{0,4096}$/.test(input.cloud_return)
      )
        return no
      const { complete } = current
      writing = true
      invoke = () => complete(input.cloud_return)
    } else {
      if (
        !Object.hasOwn(factories, tab) ||
        typeof tab !== "string" ||
        typeof token !== "string" ||
        !Number.isSafeInteger(action) ||
        typeof confirmed !== "boolean" ||
        !Array.isArray(fields)
      )
        return no
      if (token === "") {
        if (action !== 0 || confirmed || fields.length) return no
        if (tab === "harnesses" && pending) {
          const key = randomUUID()
          const task = { key }
          job = task
          current = undefined
          pending.then((entry) => {
            if (!entry) task.failed = true
            else task.result = { ...entry, panel: { ...entry.panel, token: randomUUID() } }
          })
          return { route, ok: true, waiting: true, key }
        }
        invoke = () => factories[tab](context, input.harness ?? input.project ?? input.setup)
      } else {
        if (current?.pending && job) return no
        if (current?.panel.token !== token || current.panel.tab !== tab) return no
        const command = current.commands.get(action)
        if (!command || !!command.confirm !== confirmed || (command.writing && !editable)) return no
        if (command.cancel && fields.length) return no
        const values =
          command.cancel || (action === 0 && fields.length === 0)
            ? {}
            : formValues(current.panel.fields, fields, command.writing)
        writing = command.writing
        login = command.login
        provider = command.provider
        invoke = () => command.perform(values)
      }
    }
    const signIn = tab === "harnesses" && (current?.pending || writing)
    current = undefined
    const task = { key: randomUUID(), writing }
    job = task
    const work = Promise.resolve()
      .then(invoke)
      .then((page) => {
        const prepared = prepare(tab, page, editable, secure, auth)
        if (page.browser !== undefined) {
          if (
            !provider ||
            provider !== page.browser.provider ||
            typeof page.browser.link !== "string" ||
            !/^[!-~]{0,4096}$/.test(page.browser.link) ||
            Boolean(page.browser.link) !== confirmed
          )
            invalid()
          task.launch = { cloud_provider: provider, cloud_link: page.browser.link }
        }
        if (page.handoff !== undefined) {
          const { ticket, port } = page.handoff
          if (
            !login ||
            !confirmed ||
            typeof ticket !== "string" ||
            !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(ticket) ||
            !Number.isSafeInteger(port) ||
            port < 1 ||
            port > 65535
          )
            invalid()
          task.launch = { plugin_ticket: ticket, plugin_port: port }
        }
        if (page.removal !== undefined) {
          if (tab !== "deleteProject" || !writing || !confirmed || !context.projectTargets)
            invalid()
          prepared.panel.removal = page.removal
          if (Buffer.byteLength(JSON.stringify(prepared.panel)) > capacity) invalid()
        }
        if (page.voice_clip !== undefined) {
          if (tab !== "voice" || !writing || !confirmed || !context.audioPlayback) invalid()
          task.clip = text(page.voice_clip, 960060, true)
          if (Buffer.byteLength(JSON.stringify(prepared.panel)) + task.clip.length > 1020 * 1024)
            invalid()
        }
        task.result = prepared
        if (prepared.pending && !signIn && job === task) pending = Promise.resolve(prepared)
      })
      .catch(() => {
        task.failed = true
      })
    if (signIn) retainSignIn(task, work)
    return { route, ok: true, waiting: true, key: task.key }
  }

  function watch(input) {
    if (
      job ||
      !current?.observe ||
      Object.keys(input).length !== 1 ||
      input.watch !== current.panel.token
    )
      return no
    const prior = current
    const { observe, panel } = prior
    const task = { key: randomUUID(), writing: false }
    job = task
    const work = Promise.resolve()
      .then(observe)
      .then((page) => {
        if (page === undefined) task.unchanged = true
        else {
          if (page.handoff !== undefined || page.browser !== undefined) invalid()
          task.result = prepare(
            panel.tab,
            page,
            editable,
            (panel.tab === "plugins" || panel.tab === "harnesses") && secure,
            auth
          )
          if (
            prior.pending &&
            task.result.pending &&
            isDeepStrictEqual(task.result.visit, prior.visit) &&
            isDeepStrictEqual({ ...task.result.panel, token: panel.token }, panel)
          ) {
            task.result.panel = panel
            task.unchanged = true
          }
        }
      })
      .catch(() => {
        task.failed = true
      })
    if (prior.pending) retainSignIn(task, work, prior)
    return { route, ok: true, waiting: true, key: task.key }
  }

  function poll(key) {
    if (!job || typeof key !== "string" || job.key !== key) return no
    if (job.unchanged) {
      if (job.result) current = job.result
      job = undefined
      return { route, ok: true, unchanged: true, key }
    }
    if (!job.failed && !job.result) return { route, ok: true, waiting: true, key }
    const task = job
    job = undefined
    if (task.failed) return { ...no, key, reason: task.writing ? "unconfirmed" : "unavailable" }
    current = task.result
    return {
      route,
      ok: true,
      key,
      panel: current.panel,
      ...task.launch,
      ...(task.clip && { voice_clip: task.clip })
    }
  }

  return (line) => {
    if (
      typeof line !== "string" ||
      !line.startsWith(route + ":") ||
      Buffer.byteLength(line) > capacity
    )
      return no
    try {
      const input = JSON.parse(line.slice(route.length + 1))
      if (
        (input?.harness !== undefined ||
          input?.project !== undefined ||
          input?.setup !== undefined) &&
        !acceptsTarget(input, context, editable)
      )
        return no
      if (input?.tab === "deleteProject" && input.token === "" && input.project === undefined)
        return no
      if (input?.visit !== undefined) {
        if (
          job ||
          Object.keys(input).length !== 2 ||
          !current?.visit ||
          input.visit !== current.panel.token ||
          input.host !== current.visit.host
        )
          return no
        return { route, ok: true, key: current.panel.token, auth_url: current.visit.url }
      }
      if (input?.task !== undefined) return poll(input.task)
      if (job?.writing) {
        if ((job.failed || job.result) && input?.token !== "") return no
        return { ...no, reason: "busy" }
      }
      if (input?.watch !== undefined) return watch(input)
      return start(input)
    } catch {
      return no
    }
  }
}
