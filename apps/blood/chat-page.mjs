import { conversation, verifiedSession } from "./conversation.mjs"
import { following, queueView, readQueue } from "./prompt-queue.mjs"

export async function chatPage(route, listing, page, { actions, frame, read, checkMachine }) {
  verifiedSession(route, page)
  let queue = []
  if (!frame) queue = await readQueue(route, page, read)
  await checkMachine()
  const delivery = actions?.delivery
  const fields = {}
  if (delivery) {
    fields.confirmed = await delivery.reconcile(route, page, async (cursor) => {
      const older = await read("sessions/" + route.id + "/transcript?limit=64&before=" + cursor)
      await checkMachine()
      return older
    })
    fields.edited = delivery.edited(route)
    fields.withdrawn = delivery.withdrawn(route)
    Object.assign(fields, actions.questions.offer(route, listing, page))
    if (queue && !queue.length) Object.assign(fields, delivery.offers(route, listing, page))
    fields.following = delivery.following(route, listing, page)
  } else if (!frame && following(page)) fields.following = true
  if (!frame && Number.isSafeInteger(page.eventCursor) && page.eventCursor > 0)
    fields.cursor = page.eventCursor
  const current = !delivery || delivery.currentSnapshot(route, page)
  const prompts = current ? queueView(queue) : {}
  const reserved = prompts.prompts ? Buffer.byteLength(JSON.stringify(prompts)) : 0
  const reply = conversation(route, page, { streaming: !!delivery && current, reserved })
  return Object.assign(reply, fields, prompts)
}
