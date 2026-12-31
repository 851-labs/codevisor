import { detailKey } from "./activity.mjs"
import { publicSnapshot, readablePreview } from "./conversation.mjs"
import { confirmAnswer, provisionalCandidate, unrestricted } from "./provisional-answer.mjs"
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

  async latest(route, listing, page, { streaming = false, agents } = {}) {
    const tail = activeTail(route, listing, page)
    if (!tail) {
      this.#last.delete(route)
      return undefined
    }

    const { item, turn } = tail
    const candidate = streaming && provisionalCandidate(listing, page)
    const plan = workingPlan(page)
    let steps
    if (candidate || detailKey(item)) {
      const cursor = page.eventCursor
      const target = { turn, chat: route.id, id: item.id, revision: item.revision, cursor }
      if (agents) target.agents = agents.offers(route, page)
      if (item.text) target.answer = item
      steps = await this.#steps(route, target, candidate)
      if (!item.hasDetails) steps = undefined
    } else this.#last.delete(route)

    if (!steps?.length && !plan) return undefined
    const progress = { started_ms: Date.parse(page.session.workingStartedAt), steps: steps ?? [] }
    if (plan) progress.plan = plan
    return progress
  }

  provisional(route, listing, page) {
    const last = this.#last.get(route)
    if (!last?.confirm || last.cursor !== page.eventCursor) return undefined
    return last.confirm((expected, source) => {
      if (route !== expected || page !== source || this.#last.get(route) !== last) return false
      if (activeTail(route, listing, page)?.turn !== last.turn) return false
      return provisionalCandidate(listing, page)
    })
  }

  async #steps(route, target, candidate) {
    const { chat, id, turn, revision, cursor } = target
    const last = this.#last.get(route)
    if (last?.turn === turn && last.cursor > cursor) return undefined
    if (last?.turn === turn && last.revision === revision) {
      if (!candidate && !last.confirm) return last.steps
      if (candidate && last.cursor === cursor && last.checked) return last.steps
    }

    const pending = { turn, revision, cursor }
    this.#last.set(route, pending)
    try {
      if (candidate) target.answer = structuredClone(target.answer)
      const data = await this.#read(
        "sessions/" + chat + "/transcript/" + id + "/details?after=latest"
      )
      if (this.#last.get(route) !== pending) return undefined
      const steps = workingSteps(data, target)
      if (!steps) return undefined
      if (candidate) {
        pending.confirm = confirmAnswer(data, target)
        pending.checked =
          !!pending.confirm || data.entries.at(-1)?.position > target.answer.textPosition
      }
      pending.steps = steps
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
  if (![item, page, page.session].every(unrestricted)) return undefined
  const turn = progressTurn(route, listing, page)
  if (!turn) return undefined
  return { turn, item }
}
