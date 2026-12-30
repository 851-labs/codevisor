import { createdAt, later, mirrorTranscript, sessionId, setSession } from "./delivery-fixture.mjs"
import { managedServer } from "./mac/managed-fixture.mjs"

const path = "/v1/sessions/" + sessionId
export const keepPlan = "DELETE " + path + "/plan-approval"
export const changeMode = "POST " + path + "/mode"
export const implement = "POST " + path + "/prompt"
const availableModes = [
  {
    id: "plan",
    canonicalId: "plan",
    name: "Plan",
    description: "Plans first with full system access and no command approvals."
  },
  {
    id: "read-only",
    canonicalId: "readOnly",
    name: "Read-only",
    description: "Requires approval to edit files and run commands."
  },
  {
    id: "agent",
    canonicalId: "ask",
    name: "Agent",
    description: "Read and edit files, and run commands."
  },
  {
    id: "agent-full-access",
    canonicalId: "fullAccess",
    name: "Agent (full access)",
    description: "Codex can edit files outside this workspace and run commands with network access."
  }
]

export async function planServer(
  t,
  document = "## Layout\n\n- Check both appearances.\n- Update the sidebar."
) {
  const routes = {}
  const server = await managedServer(t, { routes })
  const { detail, pages } = server
  const navigation = pages.get("/v1/navigation")
  const state = { ...server, navigation, routes }
  const provider = {
    harness: {
      id: "codex",
      readiness: { state: "ready" },
      enabled: true,
      auth: { activeAccountId: "private-account" }
    },
    configOptions: [],
    modes: { currentModeId: "agent-full-access", availableModes: structuredClone(availableModes) }
  }
  pages.set("/v1/capabilities", { harnesses: [provider] })
  setSession(state, {
    actionRequired: true,
    actionRequiredKind: "planApproval",
    pendingPlanApproval: true,
    sidebarState: "waitingForUser"
  })
  detail.stateUpdates[1].currentModeId = "plan"
  detail.pendingPlanApproval = true
  const item = detail.items.at(-1)
  delete item.phase
  Object.assign(item, {
    text: "",
    startedAt: createdAt,
    endedAt: later,
    planProposedAt: later,
    revision: 3,
    turnId: "turn-plan",
    stopReason: "end_turn",
    planDocument: document,
    planResource: {
      entryKey: "plan",
      itemId: item.id,
      fields: [
        {
          name: "text",
          encoding: "text",
          revision: 5,
          generation: 5,
          sizeBytes: document.length * 2,
          pageCount: Math.ceil(document.length / 8192)
        }
      ]
    }
  })
  mirrorTranscript(detail)
  const writes = []
  routes[keepPlan] = (body) => {
    writes.push(body)
    setSession(state, {
      actionRequired: false,
      actionRequiredKind: undefined,
      pendingPlanApproval: false,
      sidebarState: "idle"
    })
    detail.pendingPlanApproval = false
    navigation.eventCursor++
    return { status: 204 }
  }
  routes[changeMode] = (body) => {
    writes.push(body)
    detail.stateUpdates[1].currentModeId = body.modeId
    detail.eventCursor++
    return { status: 202, body: { modeId: body.modeId } }
  }
  return { ...state, writes, item, provider }
}
