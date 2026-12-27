import { toolSummary, workedSteps } from "./activity-groups.mjs"
import { validId } from "./records.mjs"

export function detailKey(item) {
  if (
    item.role !== "assistant" ||
    item.hasDetails !== true ||
    !validId(item.id) ||
    !validId(item.sessionId) ||
    !Number.isSafeInteger(item.revision) ||
    item.revision < 0
  )
    return undefined
  return "work:" + item.sessionId + ":" + item.id + ":" + item.revision
}

export function activityTarget(key) {
  const [prefix, chat, id, revision, ...extra] = key.split(":")
  if (
    prefix !== "work" ||
    !validId(chat) ||
    !validId(id) ||
    !/^(0|[1-9]\d{0,15})$/.test(revision) ||
    !Number.isSafeInteger(Number(revision)) ||
    extra.length
  )
    throw new Error("Invalid activity identifier")
  return { chat, id, revision: Number(revision) }
}

function commentary(payload, id) {
  if (
    payload.chatItemId !== id ||
    payload.phase !== "commentary" ||
    payload.offset !== 0 ||
    typeof payload.text !== "string" ||
    payload.totalLength !== payload.text.length ||
    payload.text.length > 4096 ||
    payload.origin != null ||
    payload.attribution != null ||
    payload.text.includes("<codevisor-")
  )
    return undefined
  const text = payload.text.toWellFormed().trim()
  return text ? { kind: "commentary", text } : undefined
}

export async function readActivity(key, reply, read) {
  const { chat, id, revision } = activityTarget(key)
  if (
    !reply.ok ||
    reply.route !== chat ||
    reply.lines.filter((line) => line.detail === key && !line.user).length !== 1
  )
    throw new Error("The turn is no longer available")
  const data = await read("sessions/" + chat + "/transcript/" + id + "/details?after=latest")
  if (data.itemId !== id || data.revision !== revision || !Array.isArray(data.entries))
    throw new Error("Turn changed while loading activity")
  let cursor = -1
  const steps = []
  for (const entry of data.entries) {
    if (!Number.isSafeInteger(entry.position) || entry.position <= cursor)
      throw new Error("Unexpected activity order")
    cursor = entry.position
    const payload = entry.payload
    if (payload?.chatItemId != null && payload.chatItemId !== id)
      throw new Error("Activity belongs to a different turn")
    let step
    if (payload?.sessionUpdate === "agent_message_patch") step = commentary(payload, id)
    else if (payload?.sessionUpdate === "tool_call") step = toolSummary(payload)
    if (step) steps.push(step)
  }
  return {
    route: key,
    ok: true,
    steps: workedSteps(steps.slice(-64)),
    truncated: steps.length > 64 || data.previousBefore != null
  }
}
