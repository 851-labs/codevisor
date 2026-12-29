import { conversation, verifiedSession } from "./conversation.mjs"
import { following, queueLimit, queueView, readQueue } from "./prompt-queue.mjs"

export async function chatPage(route, listing, page, { actions, frame, read, checkMachine }) {
  verifiedSession(route, page)
  let queue = []
  if (!frame) queue = await readQueue(route, page, read)
  await checkMachine()
  const delivery = actions?.delivery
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
    if (queue && queue.length < queueLimit && queue.length === (prompts.prompts?.length ?? 0)) {
      Object.assign(fields, delivery.offers(route, listing, page, queue))
    }
    const receipts = delivery.receipts(route, page)
    if (receipts.length) prompts.receipts = receipts
  }
  const reserved =
    current && (prompts.prompts || prompts.receipts)
      ? Buffer.byteLength(JSON.stringify(prompts))
      : 0
  const reply = conversation(route, page, { streaming: !!delivery && current, reserved })
  return Object.assign(reply, fields, current ? prompts : undefined)
}
