import { isDeepStrictEqual } from "node:util"

import { mcpFields, mcpRequest } from "./mcp-draft.mjs"
import { customConsent } from "./plugin-consent.mjs"
import { isMessageUuid } from "./quote-tags.mjs"
import { allowed } from "./settings-custom-plugins.mjs"
import { pathId, visible } from "./settings-plugin-details.mjs"
import { pluginConnection } from "./settings-plugin-install.mjs"
import { httpOrigin } from "./settings-plugin-sign-in.mjs"

const authorization = new Map([
  ["none", "None"],
  ["bearer", "Bearer Token"],
  ["oauth", "OAuth"]
])
const changed = "The server or your plugin preferences changed. Reopen the plugin."
function sortKeys(a, b) {
  if (a === b) return 0
  return a < b ? -1 : 1
}

function commandLine(command, args) {
  return [command, ...args].map((arg) => (arg.includes(" ") ? '"' + arg + '"' : arg)).join(" ")
}

export function customDefinition(server) {
  if (server.kind !== "managed" || server.catalogId !== undefined || server.canEdit !== true)
    return undefined
  try {
    const { name, transport, authType, oauthScope } = server
    const { metadata } = customConsent(server)
    const http = transport === "http"
    const location = http ? server.url : commandLine(server.command, server.args)
    const normalized = mcpRequest(transport, "none", { name, location })
    if (pluginConnection({ ...normalized, authType }) !== pluginConnection(server)) return undefined
    if (http && !httpOrigin(server)) return undefined
    if (!http && authType !== "none") return undefined
    if (
      oauthScope !== undefined &&
      (typeof oauthScope !== "string" || oauthScope.length > 1024 || /[\p{C}]/u.test(oauthScope))
    )
      return undefined
    const raw = (http ? server.headerNames : server.environmentNames) ?? []
    if (!Array.isArray(raw) || raw.length > 100) return undefined
    const keys = new Set()
    for (const key of raw) {
      const valid = http
        ? /^[a-zA-Z0-9!#$%&'*+.^_`|~-]+$/.test(key)
        : /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(key)
      if (!key || visible(key, 128) !== key || !valid) return undefined
      keys.add(http ? key.toLowerCase() : key)
    }
    if (keys.size !== raw.length) return undefined
    return {
      name,
      transport,
      location: http ? new URL(location).href : location,
      authType,
      scope: oauthScope ?? "",
      keys: raw.toSorted(sortKeys),
      publisher: metadata.publisher
    }
  } catch {
    return undefined
  }
}

export function editPlugin(context, plugin, { verify, reopen }) {
  const source = plugin.definition
  if (
    !source ||
    !plugin.canEdit ||
    plugin.builtin ||
    !context.write ||
    !context.secureFields ||
    !context.consent?.recordCustom
  )
    return undefined
  const { name, transport, authType, scope, location, keys, publisher } = source
  const http = transport === "http"
  const fieldName = http ? "Header" : "Variable"
  const title = "Edit " + name
  const issue = (note) => ({ title, groups: [], note, back: reopen })
  const removalKey = http ? "removeHeaders" : "removeEnv"
  const map = http ? "headers" : "env"
  const prefix = http ? "header" : "env"

  async function verified() {
    await verify()
    if (!allowed(context, publisher)) throw new Error(changed)
  }

  async function begin() {
    try {
      await verified()
    } catch {
      return issue(changed)
    }
    return overview()
  }

  function overview() {
    const rows = [
      {
        title: http ? "Server URL" : "Local command",
        detail: http ? plugin.origin : location,
        actions: [{ title: "Change…", run: editLocation }]
      }
    ]
    if (http)
      rows.push({
        title: "Authorization",
        value: authorization.get(authType),
        actions: [{ title: "Configure…", run: () => methodPage() }]
      })
    const groups = [{ title: "Connection", rows }]
    const saved = keys.map((key) => ({
      title: key,
      actions: [
        { title: "Replace…", run: () => keyPage(key) },
        confirmed(
          "Remove",
          "Remove " + key + " from " + name + "?",
          () => ({ [removalKey]: [key] }),
          true
        )
      ]
    }))
    saved.push({ title: "Add " + fieldName, actions: [{ title: "Add…", run: () => keyPage() }] })
    groups.push({ title: http ? "HTTP Headers" : "Environment Variables", rows: saved })
    return { title, groups, back: reopen }
  }

  function editLocation() {
    const field = { ...mcpFields(transport, "none")[1] }
    if (!http) field.value = location
    else field.placeholder = plugin.origin + "/…"
    const note = http
      ? "Enter a URL on " +
        plugin.origin +
        ". The server will use its existing credentials there. Add a new server to change hosts."
      : "Only run commands you trust. Changing the command or arguments removes the saved environment variables."
    return {
      title,
      note,
      groups: [],
      back: overview,
      fields: [field],
      actions: [{ title: "Review", run: reviewLocation }]
    }
  }

  function reviewLocation(values) {
    let candidate
    try {
      candidate = mcpRequest(transport, "none", { name, location: values.location })
      const subject = customConsent(candidate)
      if (!allowed(context, subject.metadata.publisher)) return issue(changed)
      if (http && httpOrigin(candidate) !== plugin.origin)
        return issue(
          "Add a new server for a different host, protocol or port. This keeps the old connection’s credentials separate."
        )
    } catch {
      return {
        ...editLocation(),
        note: "Check the location and keep credentials out of the URL or command."
      }
    }
    if (pluginConnection({ ...candidate, authType }) === plugin.connection) return overview()
    const note = http
      ? "Use existing credentials at the new address on " + plugin.origin + "?"
      : "Run " +
        commandLine(candidate.command, candidate.args) +
        "? This can install packages. Your saved environment variables will be removed."
    const disclosure =
      "You allow " +
      name +
      " to access your computer and receive workspace details and anything you share, across your devices. You agree to the Plugin Terms."
    const save = confirmed(
      "Save",
      note + " " + disclosure,
      () =>
        http
          ? { url: new URL(candidate.url).href }
          : { command: candidate.command, args: candidate.args, removeEnv: keys },
      false,
      candidate
    )
    return {
      title,
      back: editLocation,
      groups: [
        {
          title: "Plugin Access",
          note: disclosure,
          rows: [
            {
              title: http ? "Server" : "Command",
              detail: http ? plugin.origin : commandLine(candidate.command, candidate.args)
            }
          ]
        }
      ],
      actions: [{ pluginTerms: true }, save]
    }
  }

  function methodPage() {
    return {
      title: "Authorization",
      back: overview,
      groups: [
        {
          title: name,
          rows: Array.from(authorization, ([key, label]) => ({
            title: label,
            detail: authType === key ? "Current" : "",
            actions:
              key === "none" && key === authType
                ? []
                : [
                    {
                      title: (authType === key ? "Edit " : "Use ") + label + "…",
                      run: () => methodForm(key)
                    }
                  ]
          }))
        }
      ]
    }
  }

  function methodForm(key) {
    const fields = mcpFields(transport, key).filter(
      (field) => field.key === "bearerToken" || field.key.startsWith("oauth")
    )
    for (const field of fields) if (field.key === "oauthScope") field.value = scope
    const note = {
      oauth:
        "Leave both client fields blank to keep the existing settings. A new ID replaces the saved client and secret. You may need to sign in again.",
      bearer: "Enter a new bearer token. This replaces the saved token.",
      none: "This clears the bearer token. Sign out separately to disconnect an OAuth account."
    }[key]
    const operation = (values) => {
      const body = mcpRequest(transport, key, { name, location, ...values })
      if (key === "none") return { authType: key, bearerToken: "" }
      if (key === "bearer") return { authType: key, bearerToken: body.bearerToken }
      return {
        authType: key,
        bearerToken: "",
        oauthScope: body.oauthScope ?? "",
        ...(body.oauthClientId && {
          oauthClientId: body.oauthClientId,
          oauthClientSecret: body.oauthClientSecret ?? ""
        })
      }
    }
    const save = confirmed(
      "Save",
      key === "none"
        ? "Turn off authorization for " + name + "?"
        : "Use " + authorization.get(key) + " for " + name + "?",
      operation
    )
    return {
      title: authorization.get(key),
      fields,
      note,
      groups: [],
      back: methodPage,
      actions: [save]
    }
  }

  function keyPage(key) {
    const fields = [{ key: "value", title: "Value", secret: true, required: true }]
    if (!key) fields.unshift({ key: "key", title: fieldName + " name", required: true })
    const operation = (values) => {
      const label = key ?? values.key.trim()
      if (
        !key &&
        keys.some((value) => (http ? value.toLowerCase() === label.toLowerCase() : value === label))
      )
        throw new Error()
      const body = mcpRequest(transport, "none", {
        name,
        location,
        [prefix + "Name1"]: label,
        [prefix + "Value1"]: values.value
      })
      return { [map]: body[map] }
    }
    const save = confirmed(
      "Save",
      key
        ? "Replace " + key + " for " + name + "?"
        : "Add this " + fieldName.toLowerCase() + " to " + name + "?",
      operation
    )
    return { title: key ?? "Add " + fieldName, groups: [], fields, actions: [save], back: overview }
  }

  function confirmed(label, prompt, operation, destructive = false, consent) {
    const effect = http ? " The service may reconnect." : " The configured command may run."
    let used = false
    const change = async (values) => {
      if (used) throw new Error(changed)
      used = true
      let patch
      try {
        patch = operation(values)
      } catch {
        return issue("Check the values and try again. Existing keys can be updated with Replace.")
      }
      try {
        await verified()
        if (consent) {
          if (!allowed(context, customConsent(consent).metadata.publisher)) return issue(changed)
          if (!isMessageUuid(await context.consent.recordCustom(consent))) throw new Error()
        }
      } catch {
        return issue(changed)
      }
      const result = await context.write("PATCH", "mcps/" + pathId(plugin.id), patch, 200)
      const { plugins } = await context.inventory()
      const updated = plugins.find((item) => item.id === plugin.id)
      const expected = expectedDefinition(source, patch)
      if (
        !updated ||
        !isDeepStrictEqual(plugin.identity, updated.identity) ||
        !isDeepStrictEqual(updated.definition, expected) ||
        result?.id !== plugin.id ||
        result.createdAt !== plugin.identity.createdAt ||
        result.enabled !== plugin.enabled ||
        updated.enabled !== plugin.enabled ||
        !isDeepStrictEqual(customDefinition(result), expected)
      )
        throw new Error("Unconfirmed server change")
      return reopen()
    }
    return {
      title: label,
      destructive,
      confirm: prompt + effect + " Changes can sync to your other machines.",
      change
    }
  }
  return { title: "Edit Server…", run: begin }
}

function expectedDefinition(source, patch) {
  const keys = new Set([...source.keys, ...Object.keys(patch.headers ?? patch.env ?? {})])
  for (const name of patch.removeHeaders ?? patch.removeEnv ?? []) keys.delete(name)
  const expected = { ...source, keys: Array.from(keys).toSorted(sortKeys) }
  if (patch.url) expected.location = new URL(patch.url).href
  if (patch.authType) expected.authType = patch.authType
  if (patch.oauthScope !== undefined) expected.scope = patch.oauthScope
  if (patch.command) {
    const config = { name: source.name, transport: "stdio", ...patch }
    expected.publisher = customConsent(config).metadata.publisher
    expected.location = commandLine(patch.command, patch.args)
  }
  return expected
}
