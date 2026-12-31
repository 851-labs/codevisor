import { randomUUID } from "node:crypto"

import { copyChatFile } from "./chat-file-copy.mjs"
import { pictureKey } from "./picture-wire.mjs"
import { copyRequest } from "./save-copy.mjs"

const route = "@chat-file"
const fields = ["key", "action", "ticket", "path"]
const failure = { route, ok: false }
const maximum = 64 * 1024

function status({ key, ticket }, waiting = false) {
  return { route, ok: true, key, ticket, waiting }
}

export function chatTransfers(pictures, download, signal) {
  let current
  let stopped = false

  async function end(job) {
    if (!job) return
    job.abort.abort()
    await job.done
    if (current === job) current = undefined
    await job.result?.dispose()
  }

  function start(key, action, path) {
    const { file, verify, type, download: owner = download } = pictures.document(key)
    const preview = action === "preview"
    if (preview && type !== "preview") return failure
    const abort = new AbortController()
    const job = { abort, preview, key, ticket: randomUUID(), verify }
    current = job
    const stop = AbortSignal.any([signal, abort.signal])
    job.done = copyChatFile({
      file,
      download: owner,
      verify,
      signal: stop,
      beforePublish: preview
        ? undefined
        : () => {
            const ready = Promise.withResolvers()
            job.publish = ready.resolve
            return ready.promise
          },
      path: preview ? undefined : path
    }).then(
      (result) => {
        job.result = result
      },
      () => {
        job.failed = true
      }
    )
    return status(job, true)
  }

  async function poll(job) {
    if (job.failed) {
      await end(job)
      return failure
    }
    if (job.publish) return { ...status(job, true), file_ready: true }
    if (!job.result) return status(job, true)
    if (!job.preview) {
      current = undefined
      return status(job)
    }
    if (job.opened) return failure
    try {
      if ((await job.verify()) === false) throw new Error()
      if (current !== job || job.abort.signal.aborted || signal.aborted) return failure
      if (job.opened) return failure
      job.opened = true
      return { ...status(job), preview_file: job.result.path }
    } catch {
      await end(job)
      return failure
    }
  }

  async function request(line) {
    try {
      if (stopped || signal.aborted) return failure
      const data = copyRequest(line, route, fields, maximum)
      if (!data || !pictureKey.test(data.key)) return failure
      const { key, action, ticket, path } = data
      const job = current
      if (!job) {
        if (ticket !== "" || !["preview", "save"].includes(action)) return failure
        if ((action === "preview") !== (path === "")) return failure
        return start(key, action, path)
      }
      if (key !== job.key || ticket !== job.ticket || path !== "") return failure
      if (action === "poll") return await poll(job)
      if (action === "commit" && job.publish && !job.preview && !job.failed) {
        job.publish()
        job.publish = undefined
        await job.done
        return await poll(job)
      }
      if (action !== "release") return failure
      await end(job)
      return status(job)
    } catch {
      return failure
    }
  }

  async function close() {
    stopped = true
    await end(current)
  }
  return { request, close }
}
