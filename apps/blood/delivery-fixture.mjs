export const sessionId = "cc636b89-2ad4-442b-b622-d063da3bbca2"
export const messageId = "6ccaa342-5861-431b-96cf-ce642a876f87"
export const createdAt = "2026-04-13T17:10:00.000Z"
export const later = "2026-04-13T17:11:00.000Z"

export function chat(root = "/project") {
  const owner = { serverId: "local", projectId: "project", createdAt }
  const expected = {
    ...owner,
    id: sessionId,
    workspaceId: "workspace",
    pane: "pane",
    checkout: "checkout",
    root,
    checkoutCreated: createdAt,
    workspaceCreated: createdAt
  }
  const navigation = localNavigation(owner, root)
  const detail = sessionDetail(navigation.sessions[0])
  return { expected, navigation, detail }
}

export function mirrorTranscript(detail) {
  detail.conversation = detail.items.map((item) => ({
    id: item.id,
    role: item.role,
    messageId: item.messageId,
    text: item.text,
    createdAt: item.createdAt,
    isGenerating: item.isGenerating,
    attachments: item.attachments
  }))
}

export function setSession(page, change) {
  Object.assign(page.navigation.sessions[0], structuredClone(change))
  Object.assign(page.detail.session, change)
}

export function select(page, id, value) {
  const { configOptions } = page.detail.stateUpdates[0]
  configOptions.find((field) => field.id === id).currentValue = value
  setSession(page, { configSelections: { ...page.detail.session.configSelections, [id]: value } })
}

export function option(id, category, currentValue, alternative) {
  const options = [currentValue, alternative].map((value) => ({ name: value, value }))
  return { id, name: id, category, currentValue, options }
}

function localNavigation(owner, root) {
  const location = { ...owner, id: "location", folderPath: root }
  const project = { id: "project", name: "Project", origin: "codevisor", createdAt }
  const workspace = {
    ...owner,
    id: "workspace",
    name: "Workspace",
    handle: "workspace",
    hasCustomName: false,
    mainSessionId: sessionId,
    defaultCheckoutId: "checkout",
    rootDirectory: root,
    isArchived: false
  }
  const pane = {
    id: "pane",
    workspaceId: "workspace",
    providerId: "codevisor",
    paneType: "chat",
    title: "Chat",
    resourceKind: "session",
    resourceId: sessionId,
    checkoutId: "checkout",
    revision: 1,
    createdAt
  }
  return {
    eventCursor: 70,
    projects: [{ ...project, locations: [location] }],
    workspaces: [workspace],
    sessions: [chatSummary(owner, root)],
    panes: [pane],
    checkouts: [{ ...owner, id: "checkout", path: root }]
  }
}

function chatSummary(owner, root) {
  return {
    ...owner,
    id: sessionId,
    workspaceId: "workspace",
    checkoutId: "checkout",
    cwd: root,
    title: "private title",
    origin: "codevisor",
    harnessId: "codex",
    harnessAccountId: "private-account",
    agentSessionId: "native-thread",
    configSelections: { model: "gpt-5.4", effort: "high", speed: "standard" },
    sidebarState: "idle",
    hasUnreadError: false,
    actionRequired: false,
    pendingPlanApproval: false
  }
}

function sessionDetail(session) {
  const configOptions = [
    option("model", "model", "gpt-5.4", "gpt-5.3-codex"),
    option("effort", "thought_level", "high", "medium"),
    option("speed", "speed", "standard", "fast")
  ]
  const item = {
    sessionId,
    createdAt,
    updatedAt: later,
    isGenerating: false,
    hasDetails: false,
    revision: 1
  }
  const items = [
    { ...item, id: "question", sequence: 1, role: "user", text: "private prompt" },
    { ...item, id: "answer", sequence: 2, role: "assistant", phase: "final", text: "private reply" }
  ]
  const conversation = items.map(({ id, role, text, isGenerating }) => {
    return { id, role, text, createdAt, isGenerating }
  })
  return {
    session: structuredClone(session),
    eventCursor: 11,
    hasNewer: false,
    hasMore: false,
    items,
    conversation,
    promptQueue: [],
    pendingPlanApproval: false,
    setupActivities: [],
    backgroundTasks: [],
    stateUpdates: [
      { sessionUpdate: "config_option_update", configOptions },
      { sessionUpdate: "current_mode_update", currentModeId: "agent" }
    ]
  }
}
