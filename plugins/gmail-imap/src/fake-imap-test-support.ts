import type { Socket } from "node:net"

import {
  inSet,
  internalDate,
  matchesRaw,
  quote,
  tokenize,
  type Token
} from "./fake-imap-syntax-test-support.js"
import { type FakeListener, listen } from "./fake-listener-test-support.js"
import { type FakeFolder, type FakeMailbox, type FakeMessage } from "./fake-mailbox-test-support.js"
import { bodyStructure, parseMime, section } from "./fake-mime-test-support.js"

export interface FakeImapOptions {
  mailbox: FakeMailbox
  appPassword: string
}

export const googlePassword = "my-google-password"

export const startFakeImap = (options: FakeImapOptions, port = 0): Promise<FakeListener> =>
  listen((socket) => new FakeImapConnection(socket, options), port)

const capabilities = "IMAP4rev1 IDLE UIDPLUS X-GM-EXT-1 SPECIAL-USE ID NAMESPACE"

class FakeImapConnection {
  private buffer = Buffer.alloc(0)
  private parts: Array<string> = []
  private literals: Array<string> = []
  private pendingLiteral = 0
  private selected: FakeFolder | undefined
  private idleTag: string | undefined
  private knownCount = 0
  private readonly mailbox: FakeMailbox
  private readonly onChange = () => this.announce()

  constructor(
    private readonly socket: Socket,
    private readonly options: FakeImapOptions
  ) {
    this.mailbox = options.mailbox
    this.mailbox.on("changed", this.onChange)
    socket.on("data", (data) => this.receive(Buffer.from(data)))
    socket.on("close", () => this.mailbox.off("changed", this.onChange))
    socket.on("error", () => undefined)
    this.send(`* OK [CAPABILITY ${capabilities}] Fake Gmail ready`)
  }

  private receive(data: Buffer): void {
    this.buffer = Buffer.concat([this.buffer, data])
    for (;;) {
      if (this.pendingLiteral > 0) {
        if (this.buffer.length < this.pendingLiteral) return
        this.literals.push(this.buffer.subarray(0, this.pendingLiteral).toString("utf8"))
        this.parts.push(`\u0000${this.literals.length - 1}\u0000`)
        this.buffer = this.buffer.subarray(this.pendingLiteral)
        this.pendingLiteral = 0
        continue
      }
      const end = this.buffer.indexOf("\r\n")
      if (end === -1) return
      const line = this.buffer.subarray(0, end).toString("utf8")
      this.buffer = this.buffer.subarray(end + 2)
      this.line(line)
    }
  }

  private line(line: string): void {
    const literal = /\{(\d+)(\+?)\}$/.exec(line)
    if (literal !== null) {
      this.parts.push(line.slice(0, literal.index))
      this.pendingLiteral = Number(literal[1])
      if (literal[2] === "") this.send("+ Ready for literal")
      return
    }
    const command = [...this.parts, line].join("")
    const literals = this.literals
    this.parts = []
    this.literals = []
    this.command(command, literals)
  }

  private command(text: string, literals: Array<string>): void {
    if (this.idleTag !== undefined) {
      this.send(`${this.idleTag} OK IDLE terminated`)
      this.idleTag = undefined
      return
    }
    const [tagToken, name, ...args] = tokenize(text, literals)
    const tag = String(tagToken)
    let verb = String(name).toUpperCase()
    let uid = false
    if (verb === "UID") {
      uid = true
      verb = String(args.shift()).toUpperCase()
    }
    try {
      this.run(tag, verb, args, uid)
    } catch (error) {
      this.send(`${tag} BAD ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  private run(tag: string, verb: string, args: Array<Token>, uid: boolean): void {
    const ok = (text = `${verb} completed`) => this.send(`${tag} OK ${text}`)
    switch (verb) {
      case "CAPABILITY":
        this.send(`* CAPABILITY ${capabilities}`)
        return ok()
      case "LOGIN":
        return this.login(tag, String(args[0]), String(args[1]))
      case "ID":
        this.send("* ID NIL")
        return ok()
      case "NAMESPACE":
        this.send('* NAMESPACE (("" "/")) NIL NIL')
        return ok()
      case "NOOP":
      case "CHECK":
      case "ENABLE":
      case "CLOSE":
      case "UNSELECT":
        return ok()
      case "LIST":
      case "LSUB":
        this.list(verb)
        return ok()
      case "STATUS":
        return this.status(tag, String(args[0]))
      case "SELECT":
      case "EXAMINE":
        return this.select(tag, String(args[0]))
      case "SEARCH":
        this.send(`* SEARCH ${this.search(args, uid).join(" ")}`.trimEnd())
        return ok()
      case "FETCH":
        this.fetch(String(args[0]), args.slice(1), uid)
        return ok()
      case "STORE":
        this.store(String(args[0]), String(args[1]), args[2]!, uid)
        return ok()
      case "APPEND":
        return ok(`[APPENDUID 1 ${this.append(args)}] APPEND completed`)
      case "EXPUNGE":
        this.expunge()
        return ok()
      case "CREATE":
        this.mailbox.userLabels.add(String(args[0]))
        return ok()
      case "RENAME":
        this.rename(String(args[0]), String(args[1]))
        return ok()
      case "DELETE":
        this.rename(String(args[0]), undefined)
        return ok()
      case "IDLE":
        this.idleTag = tag
        this.send("+ idling")
        return this.announce()
      case "LOGOUT":
        this.send("* BYE Fake Gmail signing off")
        ok()
        this.socket.end()
        return
      default:
        this.send(`${tag} BAD Unknown command ${verb}`)
    }
  }

  private login(tag: string, user: string, password: string): void {
    if (password === googlePassword) {
      this.send(
        `${tag} NO [ALERT] Application-specific password required: https://support.google.com/accounts/answer/185833 (Failure)`
      )
      return
    }
    if (user.toLowerCase() !== this.mailbox.email || password !== this.options.appPassword) {
      this.send(`${tag} NO [AUTHENTICATIONFAILED] Invalid credentials (Failure)`)
      return
    }
    this.send(`${tag} OK [CAPABILITY ${capabilities}] ${user} authenticated (Success)`)
  }

  private list(verb: string): void {
    for (const folder of this.mailbox.folders()) {
      const flags = [folder.noselect === true ? "\\Noselect" : "\\HasNoChildren", folder.specialUse]
      this.send(`* ${verb} (${flags.filter(Boolean).join(" ")}) "/" ${quote(folder.path)}`)
    }
  }

  private status(tag: string, path: string): void {
    const folder = this.requireFolder(path)
    const members = this.members(folder)
    const unseen = members.filter((message) => !message.flags.has("\\Seen")).length
    this.send(
      `* STATUS ${quote(folder.path)} (MESSAGES ${members.length} UIDNEXT ${this.uidNext()} UIDVALIDITY 1 UNSEEN ${unseen})`
    )
    this.send(`${tag} OK STATUS completed`)
  }

  private select(tag: string, path: string): void {
    this.selected = this.requireFolder(path)
    this.knownCount = this.members(this.selected).length
    this.send("* FLAGS (\\Answered \\Flagged \\Draft \\Deleted \\Seen)")
    this.send(`* ${this.knownCount} EXISTS`)
    this.send("* 0 RECENT")
    this.send(
      "* OK [PERMANENTFLAGS (\\Answered \\Flagged \\Draft \\Deleted \\Seen \\*)] Flags permitted"
    )
    this.send("* OK [UIDVALIDITY 1] UIDs valid")
    this.send(`* OK [UIDNEXT ${this.uidNext()}] Predicted next UID`)
    this.send(`${tag} OK [READ-WRITE] ${path} selected`)
  }

  private search(args: Array<Token>, uid: boolean): Array<number> {
    const members = this.members(this.requireSelected())
    const max = members.at(-1)?.uid ?? 0
    const criteria = args[0] === "CHARSET" ? args.slice(2) : args
    const tests: Array<(message: FakeMessage) => boolean> = []
    for (let index = 0; index < criteria.length; index += 1) {
      const key = String(criteria[index]).toUpperCase()
      const value = () => String(criteria[++index])
      if (key === "ALL") continue
      if (key === "UID") {
        const set = value()
        tests.push((message) => inSet(set, message.uid, max))
      } else if (key === "X-GM-RAW") {
        const query = value()
        tests.push((message) => matchesRaw(message, query))
      } else if (key === "X-GM-MSGID") {
        const id = BigInt(value())
        tests.push((message) => message.msgId === id)
      } else if (key === "X-GM-THRID") {
        const id = BigInt(value())
        tests.push((message) => message.thrId === id)
      } else if (key === "HEADER") {
        const name = value()
        const wanted = value().toLowerCase()
        tests.push((message) => headerValue(message, name).includes(wanted))
      } else throw new Error(`Unsupported search key ${key}`)
    }
    return members
      .map((message, position) => ({ message, number: uid ? message.uid : position + 1 }))
      .filter(({ message }) => tests.every((test) => test(message)))
      .map(({ number }) => number)
  }

  private fetch(set: string, items: Array<Token>, uid: boolean): void {
    const wanted = (Array.isArray(items[0]) ? items[0] : items).map((item) =>
      String(item).toUpperCase()
    )
    for (const [position, message] of this.addressed(set, uid))
      this.socket.write(`* ${position} FETCH (${this.attributes(message, wanted, uid)})\r\n`)
  }

  private attributes(message: FakeMessage, wanted: Array<string>, uid: boolean): string {
    const parts = uid && !wanted.includes("UID") ? [`UID ${message.uid}`] : []
    for (const item of wanted) parts.push(this.attribute(message, item))
    return parts.join(" ")
  }

  private attribute(message: FakeMessage, item: string): string {
    const body = /^BODY(?:\.PEEK)?\[([^\]]*)\](?:<(\d+)\.(\d+)>)?$/.exec(item)
    if (body !== null) {
      const name = body[1] ?? ""
      const bytes = Buffer.from(section(parseMime(message.raw), name) ?? message.raw, "utf8")
      const start = Number(body[2] ?? 0)
      const slice = body[3] === undefined ? bytes : bytes.subarray(start, start + Number(body[3]))
      const origin = body[2] === undefined ? "" : `<${start}>`
      return `BODY[${name}]${origin} {${slice.length}}\r\n${slice.toString("utf8")}`
    }
    const values: Record<string, () => string> = {
      BODYSTRUCTURE: () => `BODYSTRUCTURE ${bodyStructure(parseMime(message.raw))}`,
      UID: () => `UID ${message.uid}`,
      FLAGS: () => `FLAGS (${[...message.flags].join(" ")})`,
      "X-GM-LABELS": () => `X-GM-LABELS (${[...message.labels].map(quote).join(" ")})`,
      "X-GM-THRID": () => `X-GM-THRID ${message.thrId}`,
      "X-GM-MSGID": () => `X-GM-MSGID ${message.msgId}`,
      INTERNALDATE: () => `INTERNALDATE ${internalDate(message.date)}`,
      "RFC822.SIZE": () => `RFC822.SIZE ${Buffer.byteLength(message.raw)}`,
      MODSEQ: () => "MODSEQ (1)"
    }
    const value = values[item]
    if (value === undefined) throw new Error(`Unsupported fetch item ${item}`)
    return value()
  }

  private store(set: string, action: string, values: Token, uid: boolean): void {
    const list = (Array.isArray(values) ? values : [values]).map(String)
    const adding = action.startsWith("+")
    const labels = action.toUpperCase().includes("X-GM-LABELS")
    for (const [, message] of this.addressed(set, uid)) {
      const target = labels ? message.labels : message.flags
      for (const value of list) {
        if (adding) target.add(value)
        else target.delete(value)
        if (labels && adding && !value.startsWith("\\")) this.mailbox.userLabels.add(value)
      }
    }
    this.mailbox.emit("changed")
  }

  private append(args: Array<Token>): number {
    const folder = this.requireFolder(String(args[0]))
    const flags = Array.isArray(args[1]) ? args[1].map(String) : []
    const raw = String(args.at(-1))
    const labels = folderLabel(folder)
    return this.mailbox.add(raw, labels === undefined ? [] : [labels], flags).uid
  }

  private expunge(): void {
    const folder = this.requireSelected()
    const removed = this.members(folder).filter((message) => message.flags.has("\\Deleted"))
    const label = folderLabel(folder)
    for (const message of removed.toReversed()) {
      this.send(`* ${this.members(folder).indexOf(message) + 1} EXPUNGE`)
      message.flags.delete("\\Deleted")
      if (label === undefined || label === "\\Draft") this.mailbox.remove(message)
      else message.labels.delete(label)
    }
    this.knownCount = this.members(folder).length
  }

  private rename(from: string, to: string | undefined): void {
    this.mailbox.userLabels.delete(from)
    if (to !== undefined) this.mailbox.userLabels.add(to)
    for (const message of this.mailbox.messages) {
      if (!message.labels.delete(from)) continue
      if (to !== undefined) message.labels.add(to)
    }
  }

  private announce(): void {
    if (this.idleTag === undefined || this.selected === undefined) return

    const count = this.members(this.selected).length
    if (count > this.knownCount) this.send(`* ${count} EXISTS`)
    this.knownCount = count
  }

  private addressed(set: string, uid: boolean): Array<[number, FakeMessage]> {
    const members = this.members(this.requireSelected())
    const max = uid ? (members.at(-1)?.uid ?? 0) : members.length
    return members
      .map((message, index): [number, FakeMessage] => [index + 1, message])
      .filter(([position, message]) => inSet(set, uid ? message.uid : position, max))
  }

  private members(folder: FakeFolder): Array<FakeMessage> {
    return this.mailbox.messages.filter((message) => folder.holds(message))
  }

  private uidNext(): number {
    return (this.mailbox.messages.at(-1)?.uid ?? 0) + 1
  }

  private requireSelected(): FakeFolder {
    if (this.selected === undefined) throw new Error("No mailbox selected")
    return this.selected
  }

  private requireFolder(path: string): FakeFolder {
    const folder = this.mailbox.folder(path)
    if (folder === undefined) throw new Error(`No mailbox ${path}`)
    return folder
  }

  private send(line: string): void {
    if (!this.socket.writable) return
    this.socket.write(`${line}\r\n`)
  }
}

const folderLabel = (folder: FakeFolder): string | undefined => {
  const special: Record<string, string> = {
    "\\Drafts": "\\Draft",
    "\\Sent": "\\Sent",
    "\\Flagged": "\\Starred",
    "\\Trash": "\\Trash",
    "\\Junk": "\\Spam"
  }
  if (folder.path === "INBOX") return "\\Inbox"
  if (folder.specialUse === "\\All") return undefined
  if (folder.specialUse !== undefined) return special[folder.specialUse]
  return folder.path
}

const headerValue = (message: FakeMessage, name: string): string => {
  const head = message.raw.split(/\r?\n\r?\n/)[0] ?? ""
  return new RegExp(`^${name}:[ \\t]*(.*)$`, "im").exec(head)?.[1]?.trim().toLowerCase() ?? ""
}
