import assert from "node:assert/strict"
import { mkdirSync } from "node:fs"
import { join } from "node:path"
import { setImmediate } from "node:timers/promises"

import { createdAt, option } from "./delivery-fixture.mjs"
import { addSide } from "./launch-fixture.mjs"
import { localServer } from "./local-server-fixture.mjs"
import { managedServer } from "./mac/managed-fixture.mjs"
import { opening } from "./reader.mjs"
import { managedClient, worktree } from "./worktree.mjs"

export const choice = { harness: "local-1", model: "lite", project: "project", workspace: "" }
export const uuid = /^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/
const capabilities = "GET /v1/capabilities"

export async function skillFixture(t, { installed = true, onCreate, harness, configure } = {}) {
  const routes = {}
  const serve = installed ? managedServer : localServer
  const server = await serve(t, { routes })
  const { pages, requests, root } = server
  const navigation = pages.get("/v1/navigation")
  addProject(navigation, root)
  pages.set("/v1/projects", navigation.projects)
  const extra = { skills: [{ name: "style", builtin: false, description: "Check formatting." }] }
  pages.set("/v1/composer-skills", extra)
  const provider = installModels(server, routes, harness, configure)
  installLaunches(server, routes, onCreate)

  let client
  if (installed) client = await managedClient(server.home, "interactive")
  else client = await worktree(root, { live: true })
  t.after(() => client.close())

  const { open, start, snapshot } = client
  const models = await readCatalog(t, open, "@models", installed ? "@models-refresh" : "@models")
  assert.equal(models.catalog[0].configured, "large")
  const ticket = snapshot.launch
  assert.match(ticket, uuid)

  async function select(query = choice) {
    const route = "@parameters:" + JSON.stringify(query)
    const result = await readCatalog(t, open, route)
    assert.equal(result.catalog[0].configured, query.model)
    assert.match(result.skill_ticket, uuid)
    assert.notEqual(result.skill_ticket, ticket)
    return result.skill_ticket
  }

  function launch(fields) {
    const draft = {
      ...choice,
      run_location: "projectDirectory",
      effort: "",
      parameters: [],
      files: [],
      ticket,
      retry: false,
      ...fields
    }
    return opening("@launch:" + JSON.stringify(draft), start)
  }

  return {
    open,
    submit: client.submit,
    inspect: (query) => readCatalog(t, open, "@parameters:" + JSON.stringify(query)),
    select,
    launch,
    ticket,
    root,
    extra,
    provider,
    prompts: server.prompts,
    inspections: () => requests.filter((path) => path.startsWith(capabilities)),
    lookups: () => requests.filter((path) => path.startsWith("GET /v1/composer-skills")),
    writes: () => requests.filter((path) => !path.startsWith("GET "))
  }
}

async function readCatalog(t, open, route, first = route) {
  let result = await open(first)
  assert.equal(result.route, first)
  while (result.waiting) {
    assert.equal(result.skill_ticket, undefined)
    await setImmediate(undefined, { signal: t.signal })
    result = await open(route)
  }
  assert.equal(result.route, route)
  assert.equal(result.ok, true)
  return result
}

function addProject(navigation, root) {
  const folderPath = join(root, "other")
  mkdirSync(folderPath)
  const location = {
    id: "other-location",
    projectId: "other",
    serverId: "local",
    createdAt,
    folderPath
  }
  navigation.projects.push({
    id: "other",
    name: "Other",
    origin: "codevisor",
    createdAt,
    locations: [location]
  })
}

function installModels({ root, pages }, routes, id, configure) {
  const harness = {
    id: id ?? choice.harness,
    name: "Local",
    enabled: true,
    readiness: { state: "ready" },
    auth: { activeAccountId: "team" }
  }
  const model = option("model", "model", "large", "lite")
  const original = {
    harness,
    configOptions: [model],
    skills: {
      invocationPrefix: "/",
      skills: [{ name: "Changes", invocation: "/outline", source: "plugin" }]
    }
  }
  const confirmed = {
    harness,
    configOptions: [{ ...model, currentValue: "lite" }],
    skills: {
      invocationPrefix: "/",
      commands: ["compact", "build"],
      skills: [
        {
          name: "Changes",
          invocation: "/review",
          source: "plugin",
          description: "Review changes."
        },
        { name: "Build", invocation: "/build", source: "builtin" }
      ]
    }
  }

  configure?.(original, confirmed)
  pages.delete("/v1/capabilities")
  routes[capabilities] = () => capabilityReply(original)
  for (const cwd of [undefined, root, join(root, "other"), join(root, "scratch")]) {
    const query = new URLSearchParams()
    if (cwd) query.set("cwd", cwd)
    query.set("harnessId", harness.id)
    routes[capabilities + "?" + query] = () => capabilityReply(original)
    query.set("config.model", "lite")
    routes[capabilities + "?" + query] = () => capabilityReply(confirmed)
    query.set("config.model", "large")
    routes[capabilities + "?" + query] = () => capabilityReply(original)
  }
  return confirmed
}

function capabilityReply(provider) {
  return { status: 200, body: { harnesses: [provider] } }
}

function installLaunches(server, routes, onCreate) {
  routes["POST /v1/projects/scratch"] = ({ id }, { navigation }) => {
    const path = join(server.root, "scratch")
    mkdirSync(path)
    const owner = { projectId: id, serverId: "local", createdAt }
    const locations = [{ ...owner, id: "scratch-location", folderPath: path }]
    const project = {
      id,
      name: "Scratch",
      origin: "codevisor",
      createdAt,
      isScratch: true,
      locations
    }
    navigation.projects.push(project)
    navigation.checkouts.unshift({ ...owner, id: "scratch-checkout", path })
    return { status: 201, body: project }
  }

  routes["POST /v1/workspaces"] = (body, { navigation }) => {
    const { response, page } = addSide(navigation, { ...body.session, createdBy: "user" })
    response.workspace = { ...body.workspace, ...response.workspace }
    navigation.workspaces.push(response.workspace)
    publish(server, routes, page)
    onCreate?.({ page, routes, response })
    return { status: 201, body: response }
  }

  routes["POST /v1/sessions"] = (body, { navigation }) => {
    const { response, page } = addSide(navigation, body)
    publish(server, routes, page)
    onCreate?.({ page, routes, response })
    return { status: 201, body: response.session }
  }
}

function publish({ pages, prompts }, routes, page) {
  const sessionId = page.session.id
  const path = "/v1/sessions/" + sessionId
  pages.set(path, page)
  pages.set(path + "/queue", [])
  routes["POST " + path + "/prompt"] = (prompt) => {
    prompts.push(prompt)
    return {
      status: 202,
      body: { accepted: true, sessionId, queueItemId: prompt.messageId, delivered: "sent" }
    }
  }
}
