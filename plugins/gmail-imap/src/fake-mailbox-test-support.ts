import { randomUUID } from "node:crypto"
import { EventEmitter } from "node:events"

export interface FakeMessage {
  uid: number
  msgId: bigint
  thrId: bigint
  raw: string
  labels: Set<string>
  flags: Set<string>
  date: Date
}

export interface IncomingMail {
  from: string
  to?: string
  subject: string
  body: string
  inReplyTo?: string
}

export interface FakeFolder {
  path: string
  specialUse?: string
  noselect?: boolean
  holds: (message: FakeMessage) => boolean
}

export class FakeMailbox extends EventEmitter {
  readonly messages: Array<FakeMessage> = []
  readonly userLabels = new Set<string>()
  readonly outbox: Array<{ from: string; to: Array<string>; raw: string }> = []
  filesSentMail = true
  private nextUid = 1
  private nextMsgId = 0x19a1b2c3d4e50000n

  constructor(readonly email: string) {
    super()
  }

  deliver(mail: IncomingMail): FakeMessage {
    return this.add(rawMail({ to: this.email, ...mail }), ["\\Inbox"], [])
  }

  add(raw: string, labels: ReadonlyArray<string>, flags: ReadonlyArray<string>): FakeMessage {
    const msgId = this.nextMsgId++
    const message: FakeMessage = {
      uid: this.nextUid++,
      msgId,
      thrId: this.threadFor(raw) ?? msgId,
      raw,
      labels: new Set(labels),
      flags: new Set(flags),
      date: new Date()
    }
    this.messages.push(message)
    this.emit("changed")
    return message
  }

  moveBackToInbox(message: FakeMessage): void {
    this.messages.splice(this.messages.indexOf(message), 1)
    message.uid = this.nextUid++
    message.labels.add("\\Inbox")
    this.messages.push(message)
    this.emit("changed")
  }

  archive(message: FakeMessage): void {
    message.labels.delete("\\Inbox")
    this.emit("changed")
  }

  remove(message: FakeMessage): void {
    this.messages.splice(this.messages.indexOf(message), 1)
    this.emit("changed")
  }

  sent(from: string, to: Array<string>, raw: string): void {
    this.outbox.push({ from, to, raw })
    if (!this.filesSentMail) return
    const toSelf = to.some((address) => address.toLowerCase() === this.email)
    this.add(raw, toSelf ? ["\\Sent", "\\Inbox"] : ["\\Sent"], ["\\Seen"])
  }

  folders(): Array<FakeFolder> {
    return [
      { path: "INBOX", holds: labelled("\\Inbox") },
      { path: "[Gmail]", noselect: true, holds: () => false },
      { path: "[Gmail]/All Mail", specialUse: "\\All", holds: live },
      { path: "[Gmail]/Drafts", specialUse: "\\Drafts", holds: labelled("\\Draft") },
      { path: "[Gmail]/Sent Mail", specialUse: "\\Sent", holds: labelled("\\Sent") },
      { path: "[Gmail]/Starred", specialUse: "\\Flagged", holds: labelled("\\Starred") },
      { path: "[Gmail]/Trash", specialUse: "\\Trash", holds: labelled("\\Trash") },
      { path: "[Gmail]/Spam", specialUse: "\\Junk", holds: labelled("\\Spam") },
      ...[...this.userLabels].map((label) => ({ path: label, holds: labelled(label) }))
    ]
  }

  folder(path: string): FakeFolder | undefined {
    return this.folders().find((folder) => folder.path.toLowerCase() === path.toLowerCase())
  }

  private threadFor(raw: string): bigint | undefined {
    const referenced =
      headerOf(raw, "In-Reply-To") ?? headerOf(raw, "References")?.split(/\s+/).at(-1)
    if (referenced === undefined) return undefined

    return this.messages.find((message) => headerOf(message.raw, "Message-ID") === referenced)
      ?.thrId
  }
}

const live = (message: FakeMessage): boolean =>
  !message.labels.has("\\Trash") && !message.labels.has("\\Spam")

const labelled =
  (label: string) =>
  (message: FakeMessage): boolean =>
    message.labels.has(label)

export const headerOf = (raw: string, name: string): string | undefined => {
  const head = raw.split(/\r?\n\r?\n/)[0] ?? ""
  return new RegExp(`^${name}:[ \\t]*(.*)$`, "im").exec(head)?.[1]?.trim()
}

export const rawMail = (mail: IncomingMail & { to: string }): string =>
  [
    `From: ${mail.from}`,
    `To: ${mail.to}`,
    `Subject: ${mail.subject}`,
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: <${randomUUID()}@example.com>`,
    ...(mail.inReplyTo === undefined ? [] : [`In-Reply-To: ${mail.inReplyTo}`]),
    "MIME-Version: 1.0",
    'Content-Type: text/plain; charset="UTF-8"',
    "",
    mail.body,
    ""
  ].join("\r\n")
