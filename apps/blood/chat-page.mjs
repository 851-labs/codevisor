import { readActivity } from "./activity.mjs"
import { displayedSequence } from "./attention.mjs"
import { parentPrompts } from "./bot-parent-prompt.mjs"
import { conversation, verifiedSession } from "./conversation.mjs"
import { displayedGoal } from "./goal-actions.mjs"
import { iosBuildRows } from "./ios-builds.mjs"
import { displayedPlan } from "./plan-review.mjs"
import { pluginSetupRows } from "./plugin-setup-cards.mjs"
import { following, queueLimit, queueView, readQueue } from "./prompt-queue.mjs"
import { withWorkspaceAgent } from "./workspace-agent.mjs"

export async function chatPage(
  route,
  listing,
  page,
  { actions, frame, history, progress, agents, read, checkMachine, positions = false, focused }
) {
  verifiedSession(route, page)
  const delivery = actions?.delivery
  const streaming = !!delivery && !frame
  let bodies
  if (positions) bodies = await history.newestAnswers(route, page)
  else bodies = await history.answers(route, page)
  let queue = []
  let activity, builds
  if (!frame) {
    const results = await Promise.all([
      readQueue(route, page, read),
      iosBuildRows(read, page, route.id),
      progress?.latest(route, listing, page, { streaming, agents })
    ])
    ;[queue, builds, activity] = results
  }
  await checkMachine()
  const prompts = queueView(queue)
  const fields = {}
  if (delivery) {
    fields.confirmed = await delivery.reconcile(
      route,
      page,
      async (cursor) => {
        const older = await read("sessions/" + route.id + "/transcript?limit=64&before=" + cursor)
        await checkMachine()
        return older
      },
      queue,
      prompts.prompts
    )
    fields.edited = delivery.edited(route)
    fields.withdrawn = delivery.withdrawn(route)
    Object.assign(fields, actions.questions.offer(route, listing, page))
    fields.following = delivery.following(route, listing, page)
  } else if (!frame && following(page)) fields.following = true
  if (!frame && Number.isSafeInteger(page.eventCursor) && page.eventCursor > 0)
    fields.cursor = page.eventCursor
  const current = !delivery || delivery.currentSnapshot(route, page)
  if (current && delivery) {
    Object.assign(fields, actions.queue.offer(route, listing, page, queue, prompts))
    Object.assign(fields, actions.stops.offer(route, listing, page, queue))
    Object.assign(fields, actions.config.offer(route, listing, page, queue))
    if (queue && queue.length < queueLimit && queue.length === (prompts.prompts?.length ?? 0)) {
      Object.assign(fields, delivery.offers(route, listing, page, queue))
    }
    Object.assign(fields, actions.forks?.offer(route, listing, page, queue, fields.ticket))
    Object.assign(fields, actions.goals?.offer(route, listing, page, queue, fields.ticket))
    const receipts = delivery.receipts(route, page)
    if (receipts.length) prompts.receipts = receipts
  }
  if (!frame && current) {
    const proposal = delivery
      ? actions.plans?.offer(route, listing, page, queue)
      : displayedPlan(route, listing, page, queue)
    if (proposal && !fields.question) {
      fields.proposal = proposal
      fields.question_status = "plan"
    }
  }
  if (!frame && current && !fields.goal && page.goal)
    Object.assign(fields, displayedGoal(route, listing, page))
  const followingTurn = current && fields.following && !fields.question && !fields.question_status
  let provisional
  if (streaming && followingTurn) provisional = progress?.provisional?.(route, listing, page)
  if (followingTurn && activity) fields.progress = activity
  let reserved =
    current && (prompts.prompts || prompts.receipts)
      ? Buffer.byteLength(JSON.stringify(prompts))
      : 0
  if (fields.proposal) reserved += Buffer.byteLength(JSON.stringify(fields.proposal))
  if (fields.goal) reserved += Buffer.byteLength(JSON.stringify(fields.goal))
  if (fields.progress) reserved += Buffer.byteLength(JSON.stringify(fields.progress))
  if (fields.skills) reserved += Buffer.byteLength(JSON.stringify(fields.skills))
  if (current && actions?.retries && page.session.lastTurnFailure) reserved += 256
  const display = !frame && current ? withWorkspaceAgent(route, listing, page) : route
  const reply = conversation(route, page, {
    builds: current ? builds : undefined,
    setups: !frame && current ? pluginSetupRows(page, route.id, route.serverId) : undefined,
    parentPrompt: !frame && current ? parentPrompts(display, page) : undefined,
    streaming: streaming && current,
    provisional,
    reserved: reserved + (fields.config ? Buffer.byteLength(JSON.stringify(fields.config)) : 0),
    positions,
    bodies
  })
  if (!frame && current && actions?.retries) {
    const retry = actions.retries.offer(route, listing, page, queue, reply, fields)
    if (retry) {
      fields.retry_turn = retry
      if (retry.state === "waiting") fields.following = true
    }
  }
  if (!frame && current && delivery && positions && focused) {
    const sequence = displayedSequence(route, listing, page, reply)
    if (sequence !== undefined) reply.read_sequence = sequence
  }
  if (!frame) history.latest(route, page, reply, bodies, display)
  return Object.assign(reply, fields, current ? prompts : undefined)
}

export async function readChatPage(route, listing, page, options) {
  const { detail, earlier, history, pictures, inspector, frame, read, checkMachine } = options
  if (detail) {
    await checkMachine()
    let activity
    if (frame) {
      const bodies = await history.answers(route, page)
      activity = { reply: conversation(route, page, { bodies }) }
    } else activity = await history.activity(route, page, detail)
    const { source, reply } = activity
    const result = await readActivity(detail, reply, (path) => read(path, 4 * 1024 * 1024), {
      includeToolIds: !frame,
      agents: !frame && options.agents?.offers(route, source)
    })
    await checkMachine()
    return result
  }
  const floor = frame ? 0 : history.aheadOf(route, page)
  if (floor) {
    await checkMachine()
    return { route: route.id, ok: false, history_floor: floor }
  }
  if (earlier) {
    let result
    try {
      result = await history.earlier(
        route,
        page,
        earlier.before,
        withWorkspaceAgent(route, listing, page)
      )
    } catch (error) {
      const newer = history.aheadOf(route, page)
      if (!newer) throw error
      await checkMachine()
      return { route: route.id, ok: false, history_floor: newer }
    }
    await checkMachine()
    pictures.offer(route, result.source, result.reply)
    return { ...result.reply, links: inspector.links(route, result.reply.lines) }
  }
  const positions = !frame && history.eligible(route, page)
  const reply = await chatPage(route, listing, page, { ...options, positions })
  pictures.offer(route, page, reply)
  return { ...reply, links: inspector.links(route, reply.lines) }
}
