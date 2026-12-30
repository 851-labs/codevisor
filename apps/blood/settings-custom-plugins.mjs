import { mcpFields, mcpRequest } from "./mcp-draft.mjs"
import { customConsent } from "./plugin-consent.mjs"
import { isMessageUuid } from "./quote-tags.mjs"
import { visible } from "./settings-plugin-details.mjs"
import { pluginConnection } from "./settings-plugin-install.mjs"

const title = "Add MCP Server"
const methods = new Map([
  ["oauth", "OAuth"],
  ["bearer", "Bearer Token"],
  ["none", "No Authorization"]
])
const unavailable = "The server or your plugin preferences changed. Open Plugins and try again."

export function customPlugin(context) {
  const home = () => customPlugin(context)
  const options = [
    {
      title: "HTTP",
      detail: "Connect to a server by URL.",
      actions: [{ title: "Use HTTP", run: () => editor({ context, home, transport: "http" }) }]
    },
    {
      title: "Local Command",
      detail: "Start a local process over standard input and output.",
      actions: [{ title: "Use STDIO", run: () => editor({ context, home, transport: "stdio" }) }]
    }
  ]
  return { title, groups: [{ title: "Transport", rows: options }], back: context.back }
}

function editor(flow, draft = {}, note) {
  const { transport, home } = flow
  const http = transport === "http"
  const fields = mcpFields(transport, "none").slice(0, 2)
  const [name, location] = fields
  name.required = !http
  name.value = draft.name ?? ""
  location.value = draft.location ?? ""
  const instructions = http
    ? "Use a public HTTPS URL. Leave the name blank during detection to use the suggested name. You can enter credentials separately."
    : "Use a command and public arguments. Keep credentials out of the command line. You can enter environment variables separately."
  const groups = [{ title: http ? "HTTP" : "Local Command", note: instructions, rows: [] }]
  const actions = []
  if (http) {
    actions.push({
      title: "Detect Authorization",
      confirm:
        "Contact the server at the URL you entered to check its sign-in method? This sends the URL without any credentials.",
      change: (values) => detect(flow, values)
    })
    for (const [authType, label] of methods)
      actions.push({ title: label, run: (values) => review(flow, authType, values) })
  } else actions.push({ title: "Continue", run: (values) => review(flow, "none", values) })
  return { title, note, groups, fields, actions, back: home }
}

export function allowed(context, publisher) {
  if (!context.local()) return false
  const blocked = context.blockedPublishers()
  return (
    Array.isArray(blocked) &&
    blocked.every(
      (name) =>
        typeof name === "string" &&
        /^[a-zA-Z0-9][a-zA-Z0-9.-]{0,199}$/.test(name) &&
        name.toLowerCase() !== publisher
    )
  )
}

function parse(flow, values) {
  const request = mcpRequest(flow.transport, "none", values)
  const { metadata } = customConsent(request)
  if (request.transport === "http" && new URL(request.url).host.length > 255)
    throw new Error("Invalid hostname")
  return { request, publisher: metadata.publisher }
}

function problem(flow, note) {
  return { title, groups: [], note, back: flow.home }
}

async function detect(flow, values) {
  const { context } = flow
  let parsed
  try {
    parsed = parse(flow, { name: values.name.trim() || "New Server", location: values.location })
  } catch {
    return editor(flow, {}, "Enter a public HTTPS URL or a local address without credentials.")
  }
  const { request, publisher } = parsed
  try {
    if (!allowed(context, publisher)) return problem(flow, unavailable)
    const result = await context.write("POST", "mcps/detect-auth", { url: request.url }, 200)
    if (!allowed(context, publisher)) return problem(flow, unavailable)
    if (!methods.has(result?.authType)) throw new Error()
    const suggestion = visible(result.suggestedName, 120)
    const name =
      values.name.trim() || (suggestion === result.suggestedName && suggestion) || publisher
    return review(flow, result.authType, { name, location: request.url }, true)
  } catch {
    return editor(flow, values, "Couldn’t detect authorization. Choose a method to continue.")
  }
}

async function available(context, config) {
  const { publisher, request } = config
  if (!allowed(context, publisher)) return false
  const { plugins, incomplete } = await context.inventory()
  if (!allowed(context, publisher) || incomplete) return false
  return !plugins.some((item) => item.title.toLowerCase() === request.name.toLowerCase())
}

async function review(flow, authType, values, detected = false) {
  if (!values.name?.trim()) return editor(flow, {}, "Enter a name for your server.")
  let config
  try {
    config = parse(flow, values)
  } catch {
    return editor(
      flow,
      {},
      flow.transport === "http"
        ? "Check the name and server URL. Keep credentials out of both fields."
        : "Check the name and command. Use environment variables for private values."
    )
  }
  try {
    if (!(await available(flow.context, config)))
      return editor(
        flow,
        values,
        "Choose a unique name and an allowed publisher. Check that all installed plugins are available."
      )
  } catch {
    return problem(flow, unavailable)
  }
  const back = () => editor(flow, values)
  return configure({ flow, authType, values, config, detected, back }, false)
}

function configure(state, advanced, note) {
  const { flow, config, authType, detected, back } = state
  const { request } = config
  const http = request.transport === "http"
  const endpoint = http ? new URL(request.url).origin : [request.command, ...request.args].join(" ")
  const name = request.name
  const rows = [
    { title: "Name", value: name },
    { title: http ? "Server" : "Command", detail: endpoint }
  ]
  if (http)
    rows.push({
      title: detected ? "Detected authorization" : "Authorization",
      value: methods.get(authType)
    })
  const warning = http
    ? "Adding this server can connect to its service."
    : "Adding this server can run the command and install packages on your computer."
  const access =
    "You allow " +
    name +
    " to access your computer and receive workspace details and anything you share, across your devices. You agree to the Plugin Terms."
  const groups = [
    { title: "Connection", rows },
    { title: "Plugin Access", rows: [], note: warning + " " + access }
  ]
  const fields = mcpFields(request.transport, authType)
    .slice(2)
    .filter((field) => advanced || field.required)
  const actions = [{ pluginTerms: true }]
  if (!advanced)
    actions.push({
      title: http ? "Advanced…" : "Environment Variables…",
      run: () =>
        configure(
          state,
          true,
          fields.length ? "Re-enter the token if you entered one earlier." : undefined
        )
    })
  const confirm = "Add " + name + " using " + endpoint + "? " + warning + " " + access
  let used = false
  actions.push({
    title: "Add Server",
    confirm,
    change: async (inputs) => {
      if (used) throw new Error(unavailable)
      used = true
      const { context } = flow
      let body
      try {
        if (Object.keys(inputs).some((key) => !fields.some((field) => field.key === key)))
          throw new Error()
        body = mcpRequest(request.transport, authType, { ...inputs, ...state.values })
      } catch {
        return configure(
          state,
          advanced,
          "Check the configuration fields and enter the values again."
        )
      }
      try {
        if (!(await available(context, config))) return problem(flow, unavailable)
        if (!isMessageUuid(await context.consent.recordCustom(request))) throw new Error()
      } catch {
        return problem(
          flow,
          "Couldn’t verify this plugin or save consent on this Mac. No installation was requested."
        )
      }
      if (!allowed(context, config.publisher)) return problem(flow, unavailable)
      const server = await context.write("POST", "mcps", body, 201)
      const { plugins, incomplete } = await context.inventory()
      const created = plugins.find((item) => item.title === name)
      if (incomplete || !matches(server, created, body) || !allowed(context, config.publisher))
        throw new Error("Unconfirmed MCP server")
      return context.details(created, context.back)
    }
  })
  return { title, groups, fields, actions, note, back }
}

function matches(server, created, body) {
  if (!created || !server || server.id !== created.id || server.name !== body.name) return false
  if (created.identity.catalogId !== undefined || server.catalogId !== undefined || created.builtin)
    return false
  if (server.createdAt !== created.identity.createdAt || server.kind !== "managed") return false
  if (server.enabled !== true || !created.enabled || server.authType !== body.authType) return false
  if (server.transport !== body.transport || created.connection !== pluginConnection(body))
    return false
  if (created.connection !== pluginConnection(server)) return false
  if (server.oauthScope !== body.oauthScope) return false
  return (
    namesMatch(server.headerNames, body.headers) && namesMatch(server.environmentNames, body.env)
  )
}

function namesMatch(names = [], values = {}) {
  return (
    Array.isArray(names) &&
    names.length === Object.keys(values).length &&
    new Set(names).size === names.length &&
    names.every((key) => typeof key === "string" && Object.hasOwn(values, key))
  )
}
