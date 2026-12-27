import { randomUUID } from "node:crypto"
import { isDeepStrictEqual } from "node:util"

import { checkBotPrompt, issueBotPrompt, readBotEcho } from "./bot-delivery.mjs"
import { priorEcho, promptEcho, recordedPrompt, validReceipt } from "./delivery-echo.mjs"
import { checkoutIdentity, destination } from "./delivery-rules.mjs"
import { promptInput, requireFiles } from "./prompt-input.mjs"
import { validId } from "./records.mjs"
import { MissingAttachment } from "./upload-rules.mjs"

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

function promptBody({ input, ticket, bot }, attachments) {
  const body = {
    text: input.text,
    messageId: ticket,
    clientActionId: bot ? ticket : randomUUID()
  }
  if (!bot) body.delivery = "queue"
  if (attachments) body.attachments = attachments
  return Object.freeze(body)
}

export class Delivery {
  #latest = new Map()
  #seen = new Map()
  #read
  #post
  #files

  constructor({ check, post, files }) {
    this.#read = check
    this.#post = post
    this.#files = files
  }

  async opening(route, ticket, text, checkout, verify, files) {
    if (this.#latest.has(route.id)) throw new Error("Chat already open")
    this.#latest.set(route.id, { route, ticket, checkout, verify })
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
      entry.verify(navigation, page, queue)
      if (!isDeepStrictEqual(entry.checkout, checkoutIdentity(route.root)))
        throw new Error("Checkout replaced")
      return this.#latest.get(route.id) === entry
    } catch {
      if (this.#latest.get(route.id) === entry) this.#latest.delete(route.id)
      return false
    }
  }

  async reconcile(route, page, older) {
    const entry = this.#latest.get(route.id)
    if (!entry?.body || entry.working) return this.#seen.get(route.id)?.confirmed
    let echo = promptEcho(entry, page)
    if (echo === "missing" && older) echo = await priorEcho(entry, page, older)
    else if (
      echo === "conflict" &&
      page.session?.id === route.id &&
      Array.isArray(page.items) &&
      Array.isArray(page.promptQueue) &&
      !page.promptQueue.some((row) => row?.id === entry.ticket) &&
      recordedPrompt(entry, page) === "edited"
    )
      echo = "edited"
    if (!entry.working && this.#latest.get(route.id) === entry) {
      if (echo === "confirmed") {
        this.#seen.set(route.id, { confirmed: entry.ticket })
        this.#latest.delete(route.id)
      } else if (echo === "edited") {
        this.#seen.set(route.id, { edited: entry.ticket })
      }
    }
    return this.#seen.get(route.id)?.confirmed
  }

  edited(route) {
    return this.#seen.get(route.id)?.edited
  }

  offer(route, navigation, page) {
    const current = this.#latest.get(route.id)
    if (current?.working) return undefined
    if (
      current?.body &&
      this.edited(route) !== current.ticket &&
      promptEcho(current, page) !== "confirmed"
    )
      return undefined
    if (current?.verify && !current.body && page.items?.length === 0) return current.ticket
    this.#latest.delete(route.id)
    const target = destination(route, navigation, page)
    if (!target) return undefined
    let checkout
    try {
      checkout = checkoutIdentity(route.root)
    } catch {
      return undefined
    }
    const ticket = randomUUID()
    this.#latest.set(route.id, { route, target, ticket, checkout, tail: tail(page) })
    return ticket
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
    const input = promptInput(request)
    if (!input || (entry.input && !isDeepStrictEqual(entry.input, input))) return "blocked"
    if (entry.working) return "pending"
    if (!entry.bot && this.edited(entry.route) === ticket) return "blocked"
    if (entry.accepted) return "accepted"
    if (entry.body && retry !== true) return "unknown"
    if (!entry.body && retry !== false) return "blocked"

    entry.input ??= input
    entry.working = true
    try {
      entry.accepted = await this.#deliver(entry)
      return entry.accepted ? "accepted" : "unknown"
    } catch (error) {
      if (error instanceof MissingAttachment && !entry.bot && !retry && entry.body?.attachments) {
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
    if (await this.#alreadySent(entry)) return true

    let attachments
    if (!entry.body && input.files.length) {
      attachments = await this.#files.upload(input.files)
      if (!Array.isArray(attachments) || attachments.length !== input.files.length)
        throw new Error("Incomplete upload")
      if (await this.#alreadySent(entry)) return true
    }
    entry.body ??= promptBody(entry, attachments)
    const session = entry.bot ? route.session : route.id
    const receipt = await this.#post(session, entry.body)
    return validReceipt(receipt, { ...entry, route: { id: session } })
  }

  async #alreadySent(entry) {
    if (!entry.bot) return this.#check(entry, await this.#read(entry.route)) !== "missing"
    const result = await checkBotPrompt(entry)
    if (this.#latest.get("bot:" + entry.route.id) !== entry || result === "conflict")
      throw new Error("Bot conversation changed")
    if (!entry.body) requireFiles(this.#files, entry.input.files)
    return result !== "missing"
  }

  #check(entry, { navigation, page, queue }) {
    if (!Array.isArray(queue) || this.#latest.get(entry.route.id) !== entry)
      throw new Error("Chat unavailable")
    const echo = promptEcho(entry, page, queue)
    if (echo === "conflict") throw new Error("Message conflict")
    if (echo !== "missing") return echo

    if (entry.verify) entry.verify(navigation, page, queue)
    else if (!isDeepStrictEqual(entry.target, destination(entry.route, navigation, page)))
      throw new Error("Chat changed")
    if (
      queue.length ||
      !isDeepStrictEqual(entry.tail, tail(page)) ||
      !isDeepStrictEqual(entry.checkout, checkoutIdentity(entry.route.root))
    )
      throw new Error("Chat changed")
    if (!entry.body) requireFiles(this.#files, entry.input.files)
    return echo
  }
}
