import { detailKey } from "./activity.mjs"
import { publicSnapshot, readablePreview } from "./conversation.mjs"
import { isMessageUuid } from "./quote-tags.mjs"
import { progressTurn } from "./running-turn.mjs"
import { workingPlan } from "./working-plan.mjs"
import { workingSteps } from "./working-steps.mjs"

export class TurnProgress {
  #last = new WeakMap()
  #read

  constructor(read) {
    this.#read = read
  }

  async latest(route, listing, page) {
    const tail = activeTail(route, listing, page)
    if (!tail) {
      this.#last.delete(route)
      return undefined
    }
    const { item, turn } = tail
    const plan = workingPlan(page)
    if (item.hasDetails !== true && !plan) return undefined
    const cursor = page.eventCursor
    const target = { turn, chat: route.id, id: item.id, revision: item.revision, cursor }
    let steps = []
    if (detailKey(item)) steps = await this.#steps(route, target)
    if (!steps?.length && !plan) return undefined
    const progress = { started_ms: Date.parse(page.session.workingStartedAt), steps: steps ?? [] }
    if (plan) progress.plan = plan
    return progress
  }

  async #steps(route, target) {
    const { chat, id, turn, revision, cursor } = target
    const last = this.#last.get(route)
    if (last && last.turn === turn && last.cursor <= cursor && last.revision === revision)
      return last.steps

    const pending = { turn, revision, cursor }
    this.#last.set(route, pending)
    try {
      const data = await this.#read(
        "sessions/" + chat + "/transcript/" + id + "/details?after=latest"
      )
      if (this.#last.get(route) !== pending) return undefined
      const steps = workingSteps(data, target)
      if (steps) pending.steps = steps
      return steps
    } catch {
      return undefined
    } finally {
      if (!pending.steps && this.#last.get(route) === pending) this.#last.delete(route)
    }
  }
}

function activeTail(route, listing, page) {
  const item = page.items.at(-1)
  if (!item?.isGenerating || item.role !== "assistant" || !isMessageUuid(item.id)) return undefined
  if (item.phase === "final" && item.text !== "") return undefined
  if (!readablePreview(item) || !publicSnapshot(page, page.items.length - 1)) return undefined
  const turn = progressTurn(route, listing, page)
  if (!turn) return undefined
  return { turn, item }
}
