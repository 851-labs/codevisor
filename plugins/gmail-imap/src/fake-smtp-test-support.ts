import type { Socket } from "node:net"

import { type FakeListener, listen } from "./fake-listener-test-support.js"
import type { FakeMailbox } from "./fake-mailbox-test-support.js"

export interface FakeSmtpOptions {
  mailbox: FakeMailbox
  appPassword: string
}

export const startFakeSmtp = (options: FakeSmtpOptions, port = 0): Promise<FakeListener> =>
  listen((socket) => serveSmtp(socket, options), port)

const serveSmtp = (socket: Socket, options: FakeSmtpOptions): void => {
  let buffer = ""
  let data: Array<string> | undefined
  let from = ""
  let to: Array<string> = []
  const reply = (line: string) => socket.write(`${line}\r\n`)
  const finishData = (lines: Array<string>) => {
    const raw = lines.map((line) => (line.startsWith("..") ? line.slice(1) : line)).join("\r\n")
    options.mailbox.sent(from, to, `${raw}\r\n`)
    data = undefined
    to = []
    reply("250 2.0.0 OK queued")
  }
  const command = (line: string) => {
    const verb = line.slice(0, 4).toUpperCase()
    if (verb === "EHLO" || verb === "HELO")
      reply("250-smtp.fake.gmail\r\n250-AUTH PLAIN LOGIN\r\n250 8BITMIME")
    else if (verb === "AUTH") reply(authReply(line, options))
    else if (verb === "MAIL") {
      from = addressIn(line)
      reply("250 2.1.0 OK")
    } else if (verb === "RCPT") {
      to.push(addressIn(line))
      reply("250 2.1.5 OK")
    } else if (verb === "DATA") {
      data = []
      reply("354 Go ahead")
    } else if (verb === "QUIT") {
      reply("221 2.0.0 closing connection")
      socket.end()
    } else reply("250 OK")
  }
  socket.on("error", () => undefined)
  socket.on("data", (chunk) => {
    buffer += chunk.toString("utf8")
    for (let end = buffer.indexOf("\r\n"); end !== -1; end = buffer.indexOf("\r\n")) {
      const line = buffer.slice(0, end)
      buffer = buffer.slice(end + 2)
      if (data === undefined) command(line)
      else if (line === ".") finishData(data)
      else data.push(line)
    }
  })
  reply("220 smtp.fake.gmail ESMTP ready")
}

const authReply = (line: string, options: FakeSmtpOptions): string => {
  const [, , encoded = ""] = line.split(" ")
  const [, user, password] = Buffer.from(encoded, "base64").toString("utf8").split("\u0000")
  if (user === options.mailbox.email && password === options.appPassword)
    return "235 2.7.0 Accepted"

  return "535 5.7.8 Username and Password not accepted"
}

const addressIn = (line: string): string => /<([^>]*)>/.exec(line)?.[1]?.toLowerCase() ?? ""
