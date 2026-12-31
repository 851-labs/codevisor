import { spawn, execFileSync } from "node:child_process"
import { closeSync, mkdtempSync, openSync, readSync, rmSync, writeSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"

import { WindowsPipe } from "./windows-pipe.mjs"

const HEADER_BYTES = 4

export class Desk {
  #folder
  #requests
  #replies
  #child
  #pipe

  constructor(database, serverId) {
    if (process.platform === "win32") {
      this.#pipe = new WindowsPipe(deskBinary(), database, serverId)
      return
    }
    this.#folder = mkdtempSync(join(process.env.BLOOD_KIT_SCRATCH ?? tmpdir(), "desk-"))
    const requests = join(this.#folder, "requests")
    const replies = join(this.#folder, "replies")
    execFileSync("/usr/bin/mkfifo", [requests, replies])
    this.#child = spawn(deskBinary(), [database, serverId, requests, replies], {
      stdio: ["ignore", "inherit", "inherit"]
    })
    this.#child.unref()
    this.#requests = openSync(requests, "w")
    this.#replies = openSync(replies, "r")
  }

  call(method, args, onStep) {
    const request = {
      method,
      args: args.map(sent),
      now: Date.now(),
      worktreesRoot: worktreesRoot()
    }
    this.#write(Buffer.from(JSON.stringify(request)))
    let reply = this.#reply()
    while (reply.step !== undefined) {
      this.#write(Buffer.from(JSON.stringify(told(onStep, reply.step))))
      reply = this.#reply()
    }
    return reply
  }

  #reply() {
    return JSON.parse(this.#read(this.#read(HEADER_BYTES).readUInt32BE()).toString("utf8"))
  }

  close() {
    if (this.#pipe) return this.#pipe.close()
    if (this.#requests === undefined) return
    closeSync(this.#requests)
    closeSync(this.#replies)
    this.#requests = undefined
    rmSync(this.#folder, { recursive: true, force: true })
  }

  #write(body) {
    const header = Buffer.alloc(HEADER_BYTES)
    header.writeUInt32BE(body.length)
    const message = Buffer.concat([header, body])
    if (this.#pipe) return this.#pipe.write(message)
    for (let at = 0; at < message.length;) at += writeSync(this.#requests, message, at)
  }

  #read(length) {
    if (this.#pipe) return this.#pipe.read(length)
    const bytes = Buffer.alloc(length)
    for (let at = 0; at < length;) {
      const count = readSync(this.#replies, bytes, at, length - at, null)
      if (count === 0) throw new Error("The Blood database desk stopped")
      at += count
    }
    return bytes
  }
}

const told = (onStep, step) => {
  try {
    onStep?.(step)
    return {}
  } catch (error) {
    return { objection: error.message }
  }
}

const deskBinary = () => {
  const binary = process.env.CODEVISOR_BLOOD_DESK
  if (!binary) throw new Error("Set CODEVISOR_BLOOD_DESK to the built desk")
  return binary
}

const worktreesRoot = () =>
  process.env.CODEVISOR_WORKTREES_ROOT ??
  process.env.HERDMAN_WORKTREES_ROOT ??
  join(homedir(), "codevisor")

const sent = (argument) => {
  if (argument === undefined) return { $undefined: true }
  if (Buffer.isBuffer(argument)) return argument.toString("base64")
  return argument
}
