import { randomUUID } from "node:crypto"

import { validId } from "./records.mjs"
import { voiceCalls } from "./voice-calls.mjs"

const route = "@call"
const failure = { route, ok: false, reason: "failed" }

export function voiceChannel(bots, get, write) {
  const calls = voiceCalls({
    bots,
    get,
    post: (body) => write("POST", "voice/calls", body),
    end: (id) => write("DELETE", "voice/calls/" + id)
  })
  let task
  let closed = false

  function request(line) {
    if (closed || !line.startsWith("@call:") || Buffer.byteLength(line) > 800 * 1024) return failure
    let body
    try {
      body = JSON.parse(line.slice(6))
    } catch {
      return failure
    }
    const { action, ticket, bot, scope, sdp, key } = body ?? {}
    if (action === "poll" || action === "cancel") {
      if (!task || ticket !== task.ticket) return failure
      if (action === "cancel" && !task.ending) {
        task.controller.abort()
        if (task.result?.ok) finish(task, task.result.key)
      }
      if (!task.result) return { route, ticket, ok: true, waiting: true }
      const result = task.result
      task = undefined
      return { route, ticket, ...result }
    }
    if (task) return { route, ok: false, reason: "busy" }
    const job = { ticket: randomUUID(), controller: new AbortController() }
    if (action === "start" && validId(bot) && validId(scope) && typeof sdp === "string")
      job.done = connect(job, { bot, scope, sdp, signal: job.controller.signal })
    else if (action === "hangup" && validId(key)) finish(job, key)
    else return failure
    task = job
    return { route, ticket: job.ticket, ok: true, waiting: true }
  }

  async function connect(job, input) {
    const reply = await calls.start(input)
    if (reply.ok && input.signal.aborted) finish(job, reply.key)
    else if (reply.ok) job.result = { ok: true, key: reply.key, call_answer: reply.sdp }
    else job.result = reply
  }

  function finish(job, key) {
    job.ending = true
    job.result = undefined
    job.done = calls.hangup({ key }).then((result) => {
      job.result = result
    })
  }

  async function close() {
    closed = true
    task?.controller.abort()
    await calls.close()
    task = undefined
  }

  return { request, close }
}
