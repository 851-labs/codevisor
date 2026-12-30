import { randomUUID } from "node:crypto"
import { isDeepStrictEqual } from "node:util"

import { checkBotPrompt, issueBotPrompt, readBotEcho } from "./bot-delivery.mjs"
import { leadingSkill, sessionSkills } from "./composer-skills.mjs"
import { deferredChat } from "./deferred-chat.mjs"
import { promptEcho, validReceipt } from "./delivery-echo.mjs"
import {
  chatMembership,
  checkoutIdentity,
  destination,
  waitingForAgent
} from "./delivery-rules.mjs"
import { promptInput, requireFiles } from "./prompt-input.mjs"
import { following, promptSnapshot, queueView } from "./prompt-queue.mjs"
import { prepareQuotes } from "./prompt-quotes.mjs"
import { QueuedDeliveries, receiptOwner, receiptReader, sameOwner } from "./queued-deliveries.mjs"
import { validId } from "./records.mjs"
import { runningTurn } from "./running-turn.mjs"
import { MissingAttachment } from "./upload-rules.mjs"
import { UnsentPrompt } from "./worktree-http.mjs"

export { echoed } from "./delivery-echo.mjs"
export { plainPrompt } from "./prompt-input.mjs"
export { checkoutIdentity }

const botPromptBytes = 8 * 1024

function tail(page) {
  const item = page.items.at(-1)
  return item && { id: item.id, sequence: item.sequence, revision: item.revision }
}

function unchangedOffer(entry, route, navigation, page) {
  if (!entry?.target || entry.body || !sameOwner(entry, route, page)) return false
  if (!isDeepStrictEqual(entry.target, destination(route, navigation, page))) return false
  return isDeepStrictEqual(entry.tail, tail(page))
}

function newOffer(route, navigation, page, follow, queue) {
  const target = destination(route, navigation, page)
  const verify = target ? undefined : deferredChat(route, navigation, page)
  const turn = follow && !target && !verify ? runningTurn(route, navigation, page) : undefined
  if (queue?.length && !turn) return undefined
  if (!target && !verify && !turn) return undefined
  try {
    const checkout = checkoutIdentity(route.root)
    return {
      route,
      owner: { ...route },
      target,
      skills: target ? sessionSkills(page) : [],
      turn,
      queue: turn ? structuredClone(queue) : undefined,
      verify,
      deferred: !!verify,
      checkout,
      tail: tail(page),
      ticket: randomUUID()
    }
  } catch {
    return undefined
  }
}

function promptBody({ input, ticket, bot }, attachments, quoted) {
  const body = {
    text: quoted?.wire ?? input.text,
    messageId: ticket,
    clientActionId: bot ? ticket : randomUUID()
  }
  if (!bot) body.delivery = input.delivery || "queue"
  if (attachments) body.attachments = attachments
  return Object.freeze(body)
}

export class Delivery {
  #latest = new Map()
  #seen = new Map()
  #queued = new QueuedDeliveries()
  #cursors = new Map()
  #read
  #inspect
  #supportsSteering
  #post
  #files
  #skills
  #quoteText

  constructor({ check, inspect, post, files, skills, quoteText, supportsSteering = () => false }) {
    this.#quoteText = quoteText
    this.#skills = skills
    this.#supportsSteering = supportsSteering
    this.#read = check
    this.#inspect = inspect
    this.#post = post
    this.#files = files
  }

  async opening(route, ticket, text, checkout, verify, files) {
    if (this.#latest.has(route.id)) throw new Error("Chat already open")
    this.#latest.set(route.id, { route, owner: { ...route }, ticket, checkout, verify })
    return this.submit({ session: route.id, ticket, text, files, retry: false })
  }

  async retainOpening(route, ticket) {
    const entry = this.#latest.get(route.id)
    if (
      entry?.route !== route ||
      entry.ticket !== ticket ||
      entry.working ||
      entry.body ||
      !entry.verify
    )
      return false
    try {
      const { navigation, page, queue } = await this.#read(route)
      this.#requireCurrent(entry, page)
      entry.verify(navigation, page, queue)
      return this.#latest.get(route.id) === entry
    } catch {
      if (this.#latest.get(route.id) === entry) this.#latest.delete(route.id)
      return false
    }
  }

  async reconcile(route, page, older, queue, visible) {
    if (this.#observe(route, page) !== "current") return undefined
    const latest = this.#latest.get(route.id)
    const entries = this.#queued.pending(route)
    if (latest?.body && !latest.working) entries.push(latest)
    if (!entries.length)
      return this.currentSnapshot(route, page) ? this.#record(route)?.confirmed : undefined
    const owned = entries.filter(receiptOwner(route, page))
    const read = receiptReader(route, page, queue, older, this.#read)
    const results = await Promise.all(owned.map(read))
    if (page.eventCursor !== this.#cursors.get(route.id)) return undefined

    const current = receiptOwner(route, page)
    const minimum = this.#record(route)?.cursor ?? 0
    let confirmed = page.eventCursor >= minimum ? this.#record(route)?.confirmed : undefined
    for (const [i, entry] of owned.entries()) {
      const { status, pending, cursor = page.eventCursor } = results[i]
      if (entry.working || cursor < minimum || !current(entry)) continue
      if (entry === latest ? this.#latest.get(route.id) !== entry : !this.#queued.tracks(entry))
        continue
      if (pending && visible?.some((item) => item.id === entry.ticket)) {
        this.#queued.admit(entry, pending)
        if (entry === latest) this.#latest.delete(route.id)
        continue
      }
      if (!["confirmed", "edited", "withdrawn"].includes(status)) continue
      if (cursor >= (this.#record(route)?.cursor ?? 0)) {
        this.#seen.set(route.id, { [status]: entry.ticket, owner: entry.owner, cursor })
        confirmed = this.#record(route)?.confirmed
      }
      this.#queued.settle(entry, status)
      if (entry === latest && status !== "edited") this.#latest.delete(route.id)
    }
    return confirmed
  }

  ownsQueued(route, row, page) {
    return this.#queued.owns(route, row, page)
  }

  queueChanged(route, plan, result, page) {
    const owned = plan.row && this.#queued.changed(route, plan, result, page)
    const entry = this.#latest.get(route.id)
    if (entry?.turn && !entry.working && !entry.body) this.#latest.delete(route.id)
    return owned
  }

  receipts(route, page) {
    return this.#queued.receipts(route, page)
  }

  withdrawn(route) {
    return this.#record(route)?.withdrawn
  }

  currentSnapshot(route, page) {
    const cursor = page.eventCursor
    return (
      Number.isSafeInteger(cursor) &&
      cursor >= (this.#record(route)?.cursor ?? 0) &&
      cursor === this.#cursors.get(route.id)
    )
  }

  following(route, navigation, page) {
    if (following(page) || page.eventCursor < this.#cursors.get(route.id)) return true
    if (page.eventCursor < this.#record(route)?.cursor) return true

    const membership = chatMembership(route, navigation)
    const summary = membership?.summary
    const working = summary?.sidebarState === "inProgress" || summary?.workingStartedAt != null
    if (working) return true
    if (
      summary?.sidebarState === "waitingForUser" &&
      summary.actionRequiredKind === "question" &&
      !page.pendingQuestion
    )
      return true
    if (this.#latest.get(route.id)?.body) return false
    return waitingForAgent(route, membership, navigation, page)
  }

  edited(route) {
    return this.#record(route)?.edited
  }

  offers(route, navigation, page, queue) {
    if (!this.#queued.canAdd(route)) return undefined
    const ticket = this.#offer(route, navigation, page, true, queue)
    if (!ticket || page.pendingQuestion) return undefined
    const entry = this.#latest.get(route.id)
    if (!entry.turn) {
      if (entry.skills?.length) return { ticket, skills: structuredClone(entry.skills) }
      return { ticket }
    }
    return { queue_ticket: ticket, can_steer: entry.steering }
  }

  offer(route, navigation, page) {
    return this.#offer(route, navigation, page, false)
  }

  #offer(route, navigation, page, follow, queue) {
    const current = this.#latest.get(route.id)
    const revision = this.#observe(route, page)
    if (current?.working || page?.eventCursor < this.#record(route)?.cursor) return undefined
    if (revision !== "current") {
      if (revision === "older" && unchangedOffer(current, route, navigation, page))
        return current.ticket
      if (!current?.body) this.#latest.delete(route.id)
      return undefined
    }
    if (current?.body) {
      if (!sameOwner(current, route, page)) return undefined
      const edited = this.edited(route) === current.ticket
      if (!edited && promptEcho(current, page) !== "confirmed") return undefined
    }

    if (current?.verify && !current.body && page.items?.length === 0) {
      try {
        if (!sameOwner(current, route, page)) throw new Error("Chat moved")
        current.verify(navigation, page, page.promptQueue)
        return current.ticket
      } catch {
        this.#latest.delete(route.id)
        return undefined
      }
    }
    this.#latest.delete(route.id)
    const next = newOffer(route, navigation, page, follow, queue)
    if (next?.turn) {
      next.steering = this.#supportsSteering(page.session)
      if (
        !current?.body &&
        current?.turn === next.turn &&
        current.steering === next.steering &&
        isDeepStrictEqual(current.queue, next.queue) &&
        sameOwner(current, route, page)
      )
        next.ticket = current.ticket
    }
    if (next) this.#latest.set(route.id, next)
    return next?.ticket
  }

  async offerBot(editor, listing, page, get, verify) {
    const { token, route } = editor
    const key = "bot:" + route.id
    const current = this.#latest.get(key)
    if (current?.working) return {}
    if (current?.bot?.token === token && current.body) {
      const result = await readBotEcho(current, page)
      await verify()
      if (current.working || this.#latest.get(key) !== current || result !== "confirmed") return {}
      this.#seen.set(key, { confirmed: current.ticket, token })
    }
    this.#latest.delete(key)
    const prior = this.#seen.get(key)
    const confirmed = prior?.token === token ? prior.confirmed : undefined
    const entry = issueBotPrompt(editor, listing, page, get, verify)
    if (entry) {
      if (
        current?.bot?.token === token &&
        !current.body &&
        isDeepStrictEqual(current.target, entry.target) &&
        isDeepStrictEqual(current.checkout, entry.checkout)
      )
        entry.ticket = current.ticket
      this.#latest.set(key, entry)
    }
    return { confirmed, ticket: entry?.ticket }
  }

  async discoverSkills(route) {
    const [, id, ticket] = route.split(":")
    const entry = this.#latest.get(id)
    const failed = { route, ok: false }
    if (!entry?.target || entry.body || entry.working || entry.ticket !== ticket) return failed
    const { navigation, page, queue } = await this.#read(entry.route)
    this.#requireCurrent(entry, page)
    if (queue.length || !unchangedOffer(entry, entry.route, navigation, page)) return failed
    const extra = await this.#skills(entry.route)
    if (this.#latest.get(id) !== entry || entry.working || entry.body) return failed
    this.#requireCurrent(entry, page)
    entry.extra = extra
    entry.skills = sessionSkills(page, extra)
    return { route, ok: true, skills: structuredClone(entry.skills) }
  }

  async implement(route, { navigation, page, queue }, validate) {
    const { ticket } = this.offers(route, navigation, page, queue) ?? {}
    const entry = this.#latest.get(route.id)
    if (!ticket || !entry?.target || entry.body || entry.ticket !== ticket)
      return { status: "blocked" }
    entry.planCheck = validate
    const status = await this.submit({
      session: route.id,
      ticket,
      text: "Implement the plan.",
      files: [],
      retry: false
    })
    return { status, ticket }
  }

  async submit(request) {
    const { session, ticket, retry } = request ?? {}
    const entry = this.#latest.get(session)
    if (!entry || (!entry.bot && !validId(session)) || ticket !== entry.ticket) return "blocked"
    const skill = leadingSkill(request.text, entry.skills)
    const allowQuotes = !!entry.target && !entry.bot && typeof this.#quoteText === "function"
    const prompt = promptInput(request, skill, allowQuotes)
    if (!prompt) return "blocked"
    if (entry.bot && Buffer.byteLength(prompt.text) > botPromptBytes) return "blocked"
    const { delivery = "" } = request
    if (entry.turn) {
      if (delivery !== "queue" && !(delivery === "steer" && entry.steering)) return "blocked"
    } else if (delivery !== "") return "blocked"
    const input = { ...prompt, delivery }
    if (entry.input && !isDeepStrictEqual(entry.input, input)) return "blocked"
    if (entry.working) return "pending"
    if (!entry.bot && this.edited(entry.route) === ticket) return "blocked"
    if (entry.accepted) return entry.accepted
    if (entry.body && retry !== true) return "unknown"
    if (!entry.body && retry !== false) return "blocked"

    entry.input ??= input
    entry.working = true
    try {
      entry.accepted = await this.#deliver(entry)
      return entry.accepted || "unknown"
    } catch (error) {
      if (error instanceof UnsentPrompt && !retry) entry.body = undefined
      if (error instanceof MissingAttachment && !retry && entry.body?.attachments) {
        const index = entry.body.attachments.findIndex((ref) => ref.fileId === error.fileId)
        if (index >= 0) {
          this.#files.forgetUpload(input.files[index], error.fileId)
          entry.body = undefined
        }
      }
      return entry.body ? "unknown" : "blocked"
    } finally {
      if (!entry.body) entry.input = undefined
      entry.working = false
    }
  }

  async #deliver(entry) {
    const { route, input } = entry
    if (!entry.body) requireFiles(this.#files, input.files)
    let check = await this.#prepare(entry)
    if (check.sent) return check.sent

    let attachments
    if (!entry.body && input.files.length) {
      attachments = await this.#files.upload(input.files)
      if (!Array.isArray(attachments) || attachments.length !== input.files.length)
        throw new Error("Incomplete upload")
      check = await this.#prepare(entry)
      if (check.sent) return check.sent
    }
    entry.body ??= promptBody(entry, attachments, check.quoted)
    const session = entry.bot ? route.session : route.id
    const receipt = await this.#post(session, entry.body, check.validate)
    if (!validReceipt(receipt, { ...entry, route: { id: session } })) return undefined
    if (!entry.turn || receipt.delivered === "sent") return "accepted"
    if (receipt.delivered === "steered" && entry.body.delivery !== "steer") return undefined
    return receipt.delivered
  }

  async #prepare(entry) {
    if (!entry.bot) {
      const { navigation, page, queue } = await this.#read(entry.route)
      const echo = this.#check(entry, { navigation, page, queue })
      if (echo !== "missing") {
        if (!entry.turn || echo !== "queued") return { sent: "accepted" }
        const pending = queue.find((row) => row?.id === entry.ticket)
        return { sent: pending?.steered === true ? "steered" : "queued" }
      }
      if (entry.deferred) await this.#inspect(page.session)
      const skill = leadingSkill(entry.input.text, entry.skills)
      if (skill && entry.extra && !leadingSkill(entry.input.text, sessionSkills(page))) {
        const fresh = await this.#skills(entry.route)
        if (!isDeepStrictEqual(skill, leadingSkill(entry.input.text, sessionSkills(page, fresh))))
          throw new Error("Project skill changed")
      }
      const quoted = await prepareQuotes(entry, page, this.#quoteText)
      return {
        sent: false,
        quoted,
        validate: (latest, ownership = { navigation, queue }) => {
          quoted?.validate(latest)
          if (this.#check(entry, { ...ownership, page: latest }) !== "missing")
            throw new Error("Message already present")
        }
      }
    }
    const result = await checkBotPrompt(entry)
    if (this.#latest.get("bot:" + entry.route.id) !== entry || result === "conflict")
      throw new Error("Bot conversation changed")
    if (!entry.body) requireFiles(this.#files, entry.input.files)
    return { sent: result !== "missing" && "accepted" }
  }

  #record(route) {
    const record = this.#seen.get(route.id)
    return isDeepStrictEqual(record?.owner, route) ? record : undefined
  }

  #observe(route, page) {
    const cursor = page?.eventCursor
    if (page?.session?.id !== route.id || !Number.isSafeInteger(cursor) || cursor < 0)
      return "invalid"
    if (cursor < (this.#cursors.get(route.id) ?? 0)) return "older"
    this.#cursors.set(route.id, cursor)
    return "current"
  }

  #requireCurrent(entry, page) {
    if (
      !sameOwner(entry, entry.route, page) ||
      this.#observe(entry.route, page) !== "current" ||
      page.eventCursor < this.#record(entry.route)?.cursor
    )
      throw new Error("Chat changed")
  }

  #check(entry, { navigation, page, queue }) {
    if (!Array.isArray(queue) || this.#latest.get(entry.route.id) !== entry)
      throw new Error("Chat unavailable")
    this.#requireCurrent(entry, page)
    const echo = promptEcho(entry, page, queue)
    if (echo === "conflict") throw new Error("Message conflict")
    if (entry.turn && echo === "queued") {
      const visible = queueView(promptSnapshot(page, queue))
      if (!visible.prompts?.some((item) => item.id === entry.ticket))
        throw new Error("No visible queued message")
    }
    if (echo !== "missing") return echo
    entry.planCheck?.(page, { navigation, queue })

    const skill = leadingSkill(entry.input.text, entry.skills)
    if (
      skill &&
      !isDeepStrictEqual(skill, leadingSkill(entry.input.text, sessionSkills(page, entry.extra)))
    )
      throw new Error("Skill changed")

    if (entry.turn) {
      if (
        !isDeepStrictEqual(entry.queue, promptSnapshot(page, queue)) ||
        entry.turn !== runningTurn(entry.route, navigation, page) ||
        (entry.input.delivery === "steer" && !this.#supportsSteering(page.session))
      )
        throw new Error("Running turn changed")
      entry.atSend = {
        cursor: page.eventCursor,
        turn: page.items.at(-1).turnId,
        agent: page.session.agentSessionId,
        account: page.session.harnessAccountId,
        harness: page.session.harnessId
      }
      if (!entry.body) requireFiles(this.#files, entry.input.files)
      return echo
    }
    if (entry.verify) entry.verify(navigation, page, queue)
    else if (!isDeepStrictEqual(entry.target, destination(entry.route, navigation, page)))
      throw new Error("Chat changed")
    if (queue.length || !isDeepStrictEqual(entry.tail, tail(page))) throw new Error("Chat changed")
    if (!entry.body) requireFiles(this.#files, entry.input.files)
    return echo
  }
}
