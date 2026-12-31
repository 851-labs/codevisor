import assert from "node:assert/strict"
import { test } from "node:test"

import { approvalId, claudePlan, planAnswer } from "./claude-plan-fixture.mjs"
import { openClaudePlan } from "./claude-plan.mjs"
import { sessionId, setSession } from "./delivery-fixture.mjs"
import { changeMode } from "./plan-review-fixture.mjs"
import { planReply } from "./plan-review.mjs"
import { managedClient } from "./worktree.mjs"

async function open(t, mode = "interactive", prepare) {
  const f = await claudePlan(t)
  prepare?.(f)
  const client = await managedClient(f.home, mode)
  t.after(() => client.close())
  const refresh = () => client.open(sessionId)
  const page = await refresh()
  const ticket = page.proposal?.ticket
  const send = (action, value = "", note) =>
    planReply(
      "@plan:" + JSON.stringify({ ticket, session: sessionId, action, value, note }),
      client.plan
    )
  const inspect = async () => (await send("inspect")).agent_modes
  const mutations = () => f.requests.filter((req) => !req.startsWith("GET "))
  return { ...f, refresh, send, ticket, page, inspect, mutations }
}

test("Claude plan documents occupy the generating turn without a question interaction", async (t) => {
  const f = await open(t)
  assert.equal(openClaudePlan(f.detail), true)
  assert.equal(f.page.question, undefined)
  assert.equal(f.page.question_status, "plan")
  assert.ok(f.ticket)
  assert.equal(f.page.proposal.claude, true)
  assert.equal(f.page.proposal.document, f.item.planDocument)
  assert.equal(JSON.stringify(f.page).includes(approvalId), false)
  assert.deepEqual(f.mutations(), [])
})

test("Claude changes reply to the exact approval and keep the active mode and draft intact", async (t) => {
  const f = await open(t)
  const result = await f.send("keep", "", "  Split step two. ")
  assert.deepEqual(result, { route: "@plan", ok: true, ticket: f.ticket })
  assert.ok(f.answers[0].clientActionId)
  assert.deepEqual(f.answers[0].answers, {
    exit_plan_mode: { answers: ["Keep planning"], note: "Split step two." }
  })
  assert.equal(f.answers[0].outcome, "answered")
  assert.equal((await f.refresh()).proposal?.ticket, undefined)
  assert.equal((await f.send("keep")).ok, false)
  assert.deepEqual(f.mutations(), [planAnswer])
})

for (const mode of ["default", "acceptEdits", "bypassPermissions"]) {
  test(
    "Claude plan implementation rechecks " + mode + " and never posts an extra prompt",
    async (t) => {
      const f = await open(t)
      const choice = await f.inspect()
      assert.deepEqual(
        choice.options.map((row) => row.id),
        ["default", "acceptEdits", "bypassPermissions"]
      )
      assert.deepEqual(f.mutations(), [])
      assert.equal((await f.send(choice.token, mode, "ignored note")).ok, false)
      assert.deepEqual(f.mutations(), [])
      const result = await f.send(choice.token, mode)
      assert.deepEqual(result, { route: "@plan", ok: true, ticket: f.ticket })
      assert.deepEqual(f.mutations(), [changeMode, planAnswer])
      assert.equal(f.writes[0].modeId, mode)
      assert.deepEqual(f.answers[0].answers, { exit_plan_mode: { answers: ["Implement plan"] } })
      assert.equal(f.answers[0].outcome, "answered")
      assert.deepEqual(f.prompts, [])
    }
  )
}

test("a read-only Claude plan shows the proposal but issues no approval, mode or delivery ticket", async (t) => {
  const f = await open(t, "read-only")
  assert.deepEqual(f.page.proposal, { document: f.item.planDocument })
  assert.equal(f.ticket, undefined)
  assert.equal(f.page.ticket, undefined)
  assert.equal((await f.send("keep")).ok, false)
  assert.deepEqual(f.mutations(), [])
})

test("assuming the same title is not enough to authorize Claude plan decisions", async (t) => {
  const f = await claudePlan(t)
  for (const mutate of [
    (d) => {
      d.pendingQuestion.serverId = "elsewhere"
    },
    (d) => {
      d.pendingQuestion.questionId = "wrong"
    },
    (d) => {
      d.pendingQuestion.message = "not the same context"
    },
    (d) => {
      d.pendingQuestion.questions[0].options.reverse()
    },
    (d) => {
      d.pendingQuestion.questions[0].options[0].label = "Allow"
    },
    (d) => {
      d.pendingQuestion.questions[0].isApproval = false
    },
    (d) => {
      d.pendingQuestion.questions[0].allowsOther = true
    },
    (d) => {
      d.pendingQuestion.questions[0].id = "approval"
    },
    (d) => {
      d.items.at(-1).planResumedAt = d.items.at(-1).planProposedAt
    },
    (d) => {
      d.items.at(-1).planResource.fields[0].sizeBytes++
    },
    (d) => {
      d.items.at(-1).stopReason = "cancelled"
    },
    (d) => {
      d.items.at(-1).sessionId = "other"
    },
    (d) => {
      d.items.at(-1).interactions = [{ id: approvalId, kind: "question" }]
    },
    (d) => {
      d.items.at(-1).metadata = { private: true }
    },
    (d) => {
      d.items.at(-1).isGenerating = false
    },
    (d) => {
      d.conversation.at(-1).text = "Another document"
    },
    (d) => {
      d.conversation.at(-1).isGenerating = false
    },
    (d) => {
      d.items[0].sequence = d.items.at(-1).sequence
    }
  ]) {
    const detail = structuredClone(f.detail)
    mutate(detail)
    assert.equal(openClaudePlan(detail), false, String(mutate))
  }
})

for (const [field, mutate] of [
  [
    "question ID",
    (f) => {
      f.pending.questionId = "62db5eee-69b8-4a44-84f5-209cd304628c"
    }
  ],
  [
    "plan resource",
    (f) => {
      f.item.planResource.fields[0].generation++
    }
  ],
  [
    "document",
    (f) => {
      f.item.planDocument = f.item.planDocument.replace("Layout", "Change")
    }
  ],
  [
    "earlier cursor",
    (f) => {
      f.detail.eventCursor--
    }
  ],
  [
    "changed selection",
    (f) => {
      f.detail.stateUpdates[1].currentModeId = "agent"
    }
  ],
  [
    "pending tasks",
    (f) => {
      f.detail.backgroundTasks = [{ status: "running" }]
    }
  ],
  [
    "replaced account",
    (f) => {
      setSession(f, { harnessAccountId: "replacement" })
    }
  ],
  [
    "another approval",
    (f) => {
      f.detail.pendingPlanApproval = true
    }
  ],
  [
    "edit permissions",
    (f) => {
      f.provider.modes.availableModes[1].description = "Allow more."
    }
  ]
]) {
  test("a changed Claude plan cannot start implementation after " + field, async (t) => {
    const f = await open(t)
    const approved = await f.inspect()
    mutate(f)
    assert.equal((await f.send(approved.token, "default")).ok, false)
    assert.deepEqual(f.mutations(), [])
  })
}

test("Claude plan compares both snapshots again after mode change and before answering", async (t) => {
  const f = await open(t)
  const approved = await f.inspect()
  const apply = f.routes[changeMode]
  f.routes[changeMode] = (body) => {
    const result = apply(body)
    f.navigation.sessions[0].isArchived = true
    return result
  }
  assert.equal((await f.send(approved.token, "default")).reason, "unconfirmed")
  assert.equal((await f.send(approved.token, "default")).ok, false)
  assert.deepEqual(f.mutations(), [changeMode])
})

for (const failure of ["lost response", "wrong receipt", "different outcome"]) {
  test("Claude plan prevents repeat approval after " + failure, async (t) => {
    const f = await open(t)
    f.routes[planAnswer] = () => {
      if (failure === "lost response") return { disconnect: true }
      return {
        status: 202,
        body: {
          questionId: failure === "wrong receipt" ? "another" : approvalId,
          outcome: failure === "different outcome" ? "cancelled" : "answered"
        }
      }
    }
    assert.equal((await f.send("keep")).reason, "unconfirmed")
    assert.equal((await f.refresh()).proposal?.ticket, undefined)
    assert.equal((await f.send("keep")).ok, false)
    assert.deepEqual(f.mutations(), [planAnswer])
  })
}
