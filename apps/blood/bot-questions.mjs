import { isDeepStrictEqual } from "node:util"

import { projectBots, verifyBot } from "./bot-roster.mjs"
import { botQuestionDestination, checkoutIdentity } from "./delivery-rules.mjs"
import { validId } from "./records.mjs"

function waiting(session) {
  return (
    session?.actionRequired === true &&
    ["question", "approval"].includes(session.actionRequiredKind) &&
    session.sidebarState === "waitingForUser" &&
    session.workingStartedAt === undefined &&
    !session.hasUnreadError &&
    !session.pendingPlanApproval &&
    !session.talkingToAgent &&
    session.lastTurnFailure == null &&
    session.updateGate == null &&
    session.autoResume == null
  )
}

export function botWaiting(owner, listing) {
  return waiting(listing.navigation.sessions.find((row) => row?.id === owner.session))
}

function verifiedTarget(owner, listing, page) {
  const { navigation, bots } = listing
  const info = { kind: "local", id: owner.server, machineId: owner.machine }
  verifyBot(owner, projectBots(info, navigation, bots).routes.get(owner.id))
  const target = botQuestionDestination(owner, listing, page)
  if (!validId(target?.account)) return undefined
  const summary = navigation.sessions.find((row) => row?.id === owner.session)
  const { session } = page
  if (
    !waiting(summary) ||
    !waiting(session) ||
    summary.actionRequiredKind !== session.actionRequiredKind
  )
    return undefined
  if (!isDeepStrictEqual(session.latestBotMessage, summary.latestBotMessage)) return undefined
  const preview = session.latestBotMessage
  if (
    preview !== undefined &&
    (typeof preview?.text !== "string" ||
      !Array.isArray(preview.attachmentNames) ||
      !preview.attachmentNames.every((name) => typeof name === "string"))
  )
    return undefined
  return target
}

export function botQuestionView(editor, snapshot, opening) {
  const owner = editor.route
  const { page, queue } = snapshot
  if (!page || !Array.isArray(queue) || !isDeepStrictEqual(page.promptQueue, queue))
    return undefined
  const target = verifiedTarget(owner, snapshot, page)
  if (!target) return undefined
  if (opening) {
    const { listing, context } = opening
    if (!isDeepStrictEqual(verifiedTarget(owner, listing, page), target)) return undefined
    if (
      context?.eventCursor !== page.eventCursor ||
      context.hasNewer !== false ||
      !isDeepStrictEqual(context.pendingQuestion, page.pendingQuestion) ||
      !isDeepStrictEqual(context.items?.at(-1), page.items?.at(-1))
    )
      return undefined
  }
  const session = { ...page.session }
  delete session.latestBotMessage
  return {
    page: { ...page, session },
    checkout: {
      target,
      scope: editor.token,
      folder: checkoutIdentity(target.route.root),
      queue: structuredClone(queue)
    }
  }
}
