import { mirrorTranscript, sessionId, setSession } from "./delivery-fixture.mjs"
import { planServer } from "./plan-review-fixture.mjs"

export const approvalId = "f326ccb0-b80a-481e-a98f-7ca00c640998"
export const planAnswer = "POST /v1/sessions/" + sessionId + "/questions/" + approvalId + "/answer"

export async function claudePlan(t) {
  const f = await planServer(t)
  const { item, provider, detail, routes } = f
  provider.harness.id = "claude-code"
  provider.modes = {
    currentModeId: "plan",
    availableModes: [
      { id: "plan", name: "Plan", canonicalId: "plan", description: "Review the plan first." },
      {
        id: "default",
        name: "Ask before edits",
        canonicalId: "ask",
        description: "Ask before applying changes."
      },
      {
        id: "acceptEdits",
        name: "Accept edits",
        canonicalId: "autoEdit",
        description: "Allow edits."
      },
      {
        id: "bypassPermissions",
        name: "Full access",
        canonicalId: "fullAccess",
        description: "Allow all tools."
      }
    ]
  }
  setSession(f, {
    harnessId: "claude-code",
    actionRequiredKind: "approval",
    pendingPlanApproval: false
  })
  detail.pendingPlanApproval = false
  detail.pendingQuestion = {
    questionId: approvalId,
    serverId: detail.session.serverId,
    sessionUpdate: "question",
    questions: [
      {
        allowsOther: false,
        header: "Plan",
        id: "exit_plan_mode",
        isApproval: true,
        question: "Ready to implement this plan?",
        options: [
          { label: "Implement plan", description: "Start building" },
          { label: "Keep planning", description: "Keep refining in plan mode" }
        ]
      }
    ]
  }
  delete item.stopReason
  delete item.endedAt
  Object.assign(item, {
    id: "93cb7dbf-0d86-4068-a17f-618713d8bb77",
    turnId: "e97128fb-dd86-47fc-9d69-3922f3ac116e",
    isGenerating: true
  })
  item.planResource.itemId = item.id
  mirrorTranscript(detail)
  const answers = []
  routes[planAnswer] = (body) => {
    answers.push(body)
    return { status: 202, body: { questionId: approvalId, outcome: body.outcome } }
  }
  return { ...f, pending: detail.pendingQuestion, answers }
}
