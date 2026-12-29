import { randomUUID } from "node:crypto"
import { isDeepStrictEqual } from "node:util"

import { checkBotPrompt, issueBotPrompt, readBotEcho } from "./bot-delivery.mjs"
import { deferredChat } from "./deferred-chat.mjs"
import { priorEcho, promptEcho, recordedPrompt, validReceipt } from "./delivery-echo.mjs"
import {
  chatMembership,
  checkoutIdentity,
  destination,
  waitingForAgent
} from "./delivery-rules.mjs"
import { promptInput, requireFiles } from "./prompt-input.mjs"
import { validId } from "./records.mjs"
import { runningTurn } from "./running-turn.mjs"
import { MissingAttachment } from "./upload-rules.mjs"
import { UnsentPrompt } from "./worktree-http.mjs"

export { echoed } from "./delivery-echo.mjs"
export { plainPrompt } from "./prompt-input.mjs"

export { checkoutIdentity }

export function following(detail) {
  return (
    detail?.session?.sidebarState === "inProgress" ||
    detail?.items?.some((item) => item.isGenerating === true) ||
    (detail?.promptQueue?.length ?? 0) > 0
  )
}

function tail(page) {
  const item = page.items.at(-1)
  return item && { id: item.id, sequence: item.sequence, revision: item.revision }
}

function sameOwner(entry, route, page) {
  if (!isDeepStrictEqual(entry.owner, route)) return false
  const session = page?.session
  if (!session || session.checkoutId !== route.checkout || session.cwd !== route.root) return false
  const fields = ["id", "serverId", "projectId", "workspaceId", "createdAt"]
  if (fields.some((key) => session[key] !== route[key])) return false
  try {
    return isDeepStrictEqual(entry.checkout, checkoutIdentity(route.root))
  } catch {
    return false
  }
}

function unchangedOffer(entry, route, navigation, page) {
  if (!entry?.target || entry.body || !sameOwner(entry, route, page)) return false
  if (!isDeepStrictEqual(entry.target, destination(route, navigation, page))) return false
  return isDeepStrictEqual(entry.tail, tail(page))
}

function newOffer(route, navigation, page, follow) {
  const target = destination(route, navigation, page)
  const verify = target ? undefined : deferredChat(route, navigation, page)
  const turn =
    follow && !target && !verify && !page.promptQueue?.length
      ? runningTurn(route, navigation, page)
      : undefined
  if (!target && !verify && !turn) return undefined
  try {
    const checkout = checkoutIdentity(route.root)
    return {
      route,
      owner: { ...route },
      target,
      turn,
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

function promptBody({ input, ticket, bot }, attachments) {
  const body = {
    text: input.text,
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
  #cursors = new Map()
  #read
  #inspect
  #supportsSteering
  #post
  #files

  constructor({ check, inspect, post, files, supportsSteering = () => false }) {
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

  async reconcile(route, page, older) {
    if (this.#observe(route, page) !== "current") return undefined
    const entry = this.#latest.get(route.id)
    const prior = this.#record(route)
    let cursor = page.eventCursor
    if (!entry?.body || entry.working) return cursor < prior?.cursor ? undefined : prior?.confirmed
    if (!sameOwner(entry, route, page)) return undefined
    let echo = promptEcho(entry, page)
    if (echo === "missing" && older) {
      const history = await priorEcho(entry, page, older)
      if (this.#observe(route, page) !== "current" || !sameOwner(entry, route, page))
        return undefined
      echo = history.status
      cursor = history.cursor ?? cursor
    } else if (
      echo === "conflict" &&
      page.session?.id === route.id &&
      Array.isArray(page.items) &&
      Array.isArray(page.promptQueue) &&
      !page.promptQueue.some((row) => row?.id === entry.ticket) &&
      recordedPrompt(entry, page) === "edited"
    )
      echo = "edited"
    if (cursor < prior?.cursor) return undefined
    if (
      entry.turn &&
      echo === "missing" &&
      !following(page) &&
      (await this.#withdrawn(entry, page))
    ) {
      if (
        !entry.working &&
        this.#latest.get(route.id) === entry &&
        this.currentSnapshot(route, page)
      ) {
        this.#seen.set(route.id, { withdrawn: entry.ticket, owner: entry.owner, cursor })
        this.#latest.delete(route.id)
      }
      return undefined
    }
    if (!entry.working && this.#latest.get(route.id) === entry) {
      if (echo === "confirmed") {
        this.#seen.set(route.id, { confirmed: entry.ticket, owner: entry.owner, cursor })
        this.#latest.delete(route.id)
      } else if (echo === "edited") {
        this.#seen.set(route.id, { edited: entry.ticket, owner: entry.owner, cursor })
      }
    }
    return this.#record(route)?.confirmed
  }

  async #withdrawn(entry, page) {
    const { route, atSend } = entry
    if (!atSend || entry.accepted !== "queued" || page.eventCursor <= atSend.cursor) return false
    const item = page.items.at(-1)
    if (
      item?.id !== entry.tail?.id ||
      item.sequence !== entry.tail.sequence ||
      item.turnId !== atSend.turn
    )
      return false
    if (
      atSend.agent !== page.session.agentSessionId ||
      atSend.account !== page.session.harnessAccountId ||
      atSend.harness !== page.session.harnessId
    )
      return false
    try {
      const { navigation, page: fresh, queue } = await this.#read(route)
      return (
        Array.isArray(queue) &&
        !queue.length &&
        isDeepStrictEqual(page, fresh) &&
        sameOwner(entry, route, fresh) &&
        !!destination(route, navigation, fresh)
      )
    } catch {
      return false
    }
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

  offers(route, navigation, page) {
    const ticket = this.#offer(route, navigation, page, true)
    if (!ticket || page.pendingQuestion) return undefined
    const entry = this.#latest.get(route.id)
    if (!entry.turn) return { ticket }
    return { queue_ticket: ticket, can_steer: entry.steering }
  }

  offer(route, navigation, page) {
    return this.#offer(route, navigation, page, false)
  }

  #offer(route, navigation, page, follow) {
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
    const next = newOffer(route, navigation, page, follow)
    if (next?.turn) {
      next.steering = this.#supportsSteering(page.session)
      if (
        !current?.body &&
        current?.turn === next.turn &&
        current.steering === next.steering &&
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

  async submit(request) {
    const { session, ticket, retry } = request ?? {}
    const entry = this.#latest.get(session)
    if (!entry || (!entry.bot && !validId(session)) || ticket !== entry.ticket) return "blocked"
    const prompt = promptInput(request)
    if (!prompt) return "blocked"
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
    entry.body ??= promptBody(entry, attachments)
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
      return {
        sent: false,
        validate: (latest, ownership = { navigation, queue }) => {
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
    if (echo !== "missing") return echo

    if (entry.turn) {
      if (
        queue.length ||
        page.promptQueue?.length ||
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
