import { createdAt, later, mirrorTranscript, sessionId, setSession } from "./delivery-fixture.mjs"
import { managedServer } from "./mac/managed-fixture.mjs"

export async function activityServer(t) {
  const routes = {}
  const server = await managedServer(t, { routes })
  const navigation = server.pages.get("/v1/navigation")
  const fixture = { ...server, navigation, routes, sessionId }

  prepareHome(fixture)
  const child = addReview(fixture)
  const task = addPreview(fixture)
  const exec = addComparison(fixture)
  return { ...fixture, child, task, exec }
}

function prepareHome(fixture) {
  const { navigation, detail, pages, routes } = fixture
  pages.get("/v1/info").machineId = "trailhead-mac"
  navigation.projects[0].name = "Trailhead"
  Object.assign(navigation.workspaces[0], {
    name: "Elevation profile",
    handle: "elevation-profile"
  })
  navigation.panes[0].title = "Smooth the elevation chart"
  setSession(fixture, {
    title: navigation.panes[0].title,
    createdBy: "user",
    harnessAccountId: undefined,
    agentSessionId: "ridge-profile"
  })

  const [prompt, answer] = detail.items
  answer.hasDetails = true
  routes["GET /v1/sessions/" + sessionId + "/transcript/" + answer.id + "/details?after=latest"] =
    () => ({
      status: 200,
      body: {
        itemId: answer.id,
        revision: answer.revision,
        sessionId,
        eventCursor: detail.eventCursor,
        entries: ["prepare-series", "render-chart"].map((id, i) => ({
          key: "tool:" + id,
          position: i + 1,
          revision: 1,
          payload: {
            sessionUpdate: "tool_call",
            toolCallId: id,
            title: i ? "Render chart previews" : "Prepare elevation samples",
            kind: "execute",
            status: "completed"
          }
        }))
      }
    })
  prompt.text =
    "Smooth the elevation chart without losing the peaks. Preview Ridge Loop in both themes."
  answer.text = [
    "The line now passes through each sample without adding peaks between points.",
    "",
    "```swift",
    "LineMark(",
    '    x: .value("Distance", point.distance),',
    '    y: .value("Elevation", point.elevation)',
    ")",
    ".interpolationMethod(.monotone)",
    "```",
    "",
    "The light preview is ready. I’m checking the dark theme, summit markers, and compact labels."
  ].join("\n")
  mirrorTranscript(detail)
  serveRevision(routes, detail)
}

function addReview({ navigation, detail, pages, routes }) {
  const child = {
    ...structuredClone(navigation.sessions[0]),
    id: "368fe04a-6ff1-46c3-9ffc-55f05ea80b0a",
    title: "Review compact labels",
    agentSessionId: "compact-labels",
    createdBy: "agent",
    createdByAgentId: sessionId,
    createdByAgentMachineId: detail.session.serverId,
    createdAt: later,
    sidebarState: "inProgress"
  }
  navigation.sessions.push(child)
  navigation.panes.push({
    ...navigation.panes[0],
    id: "labels",
    title: child.title,
    resourceId: child.id,
    createdAt: later
  })

  const review = structuredClone(detail)
  review.session = structuredClone(child)
  review.items = [
    {
      ...detail.items[0],
      id: "compact-width",
      sessionId: child.id,
      createdAt: later,
      text: "Check that distance labels stay legible at the narrowest chart width."
    }
  ]
  mirrorTranscript(review)
  const path = "/v1/sessions/" + child.id
  pages.set(path, review)
  pages.set(path + "/queue", [])
  serveRevision(routes, review)
  return child
}

function serveRevision(routes, page) {
  routes["GET /v1/sessions/" + page.session.id + "/transcript?limit=1&before=0"] = () => ({
    status: 200,
    body: { eventCursor: page.eventCursor, items: [], hasNewer: false, hasMore: false }
  })
}

function addPreview(fixture) {
  const task = {
    id: "preview:ridge-loop",
    description: "Render chart previews",
    status: "running",
    taskType: "local_bash",
    command: "swift run TrailPreview RidgeLoop",
    startedAt: createdAt,
    toolUseId: "render-chart",
    canStop: true,
    hasOutput: true
  }
  fixture.detail.backgroundTasks = [task]
  const path = "/v1/sessions/" + sessionId + "/tasks/" + encodeURIComponent(task.id)
  serveTask(fixture, path, [
    "Ridge Loop · 8.2 km",
    "Light preview ready",
    "Rendering dark preview…"
  ])
  return task
}

function addComparison(fixture) {
  const exec = {
    taskId: "summit-samples",
    sessionId,
    description: "Check summit markers",
    command: "node scripts/compare-elevation.mjs ridge-loop",
    machine: { machineId: "studio", name: "Mac Studio" },
    startedAt: later,
    outputPath: "/trailhead/logs/elevation.log"
  }
  const path = "/v1/workspaces/" + fixture.detail.session.workspaceId + "/exec-tasks"
  fixture.pages.set(path, { items: [exec] })
  serveTask(fixture, path + "/" + exec.taskId, [
    "Loaded 864 elevation samples",
    "Checking 12 summit markers…"
  ])
  return exec
}

function serveTask({ pages, routes }, path, lines) {
  pages.set(path + "/output", { lines })
  routes["POST " + path + "/stop"] = () => ({ status: 204 })
}
