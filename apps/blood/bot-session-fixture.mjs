import { mkdir } from "node:fs/promises"
import { join } from "node:path"

import { option } from "./delivery-fixture.mjs"

export async function registerSession(sample, pages, root) {
  const { bot, session, routes } = sample
  const { createdAt, serverId, projectId, workspaceId } = session
  const navigation = pages.get("/v1/navigation")
  const path = join(root, "fern")
  await mkdir(path)
  bot.rootPath = path
  const checkoutId = "fern-directory"
  const location = { projectId, serverId, folderPath: path }
  navigation.projects.find((row) => row.id === projectId).locations = [location]
  const workspace = navigation.workspaces.find((row) => row.id === workspaceId)
  Object.assign(workspace, { defaultCheckoutId: checkoutId, rootDirectory: path })
  navigation.checkouts.push({ id: checkoutId, path, projectId, serverId, createdAt })
  navigation.panes.push({
    id: "fern-pane",
    workspaceId,
    providerId: "codevisor",
    resourceKind: "session",
    paneType: "chat",
    resourceId: session.id,
    checkoutId,
    createdAt
  })
  const model = option("model", "model", "gpt-5.4", "gpt-5.3-codex")
  model.name = "Model"
  model.options[0].name = "GPT-5.4"
  model.options[1].name = "GPT-5.3 Codex"
  const effort = option("effort", "thought_level", "high", "medium")
  effort.name = "Reasoning"
  effort.options[0].name = "High"
  effort.options[1].name = "Medium"
  const configOptions = [model, effort]
  Object.assign(session, {
    cwd: path,
    origin: "codevisor",
    checkoutId,
    harnessId: "codex",
    agentSessionId: "private-agent",
    harnessAccountId: "private-account",
    latestBotMessage: { text: sample.conversation.messages[0].text },
    configSelections: { model: model.currentValue, effort: effort.currentValue }
  })
  const page = {
    session: structuredClone(session),
    eventCursor: 10,
    hasNewer: false,
    promptQueue: [],
    items: [],
    stateUpdates: [{ sessionUpdate: "config_option_update", configOptions }]
  }
  const prefix = "/v1/sessions/" + session.id
  pages.set(prefix, page)
  pages.set(prefix + "/queue", [])
  const changes = []
  const post = "POST " + prefix + "/config"
  routes[post] = (body) => {
    changes.push(body)
    const { configId, value } = body
    configOptions.find((field) => field.id === configId).currentValue = value
    session.configSelections[configId] = value
    page.session.configSelections[configId] = value
    page.eventCursor++
    navigation.eventCursor++
    return { status: 202, body: { configId, configOptions } }
  }
  return { post, changes, configOptions, navigation, page, path }
}
