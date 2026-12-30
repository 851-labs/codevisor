import { importUpload } from "./import-upload.mjs"

const start = "@import-entries"
const cancel = "@cancel-import"
const progress = "@import-progress"
const states = new Set([
  "imported",
  "blocked",
  "empty",
  "unconfirmed",
  "cancelled",
  "changed",
  "invalid"
])

const inactiveAfter = 60000
const stalledAfter = 300000
const drainFor = 2000

export function treeImports(transport, now = () => performance.now()) {
  let active

  function transfer() {
    if (!active) throw new Error("Import cancelled")
    return active
  }

  async function upload(entry) {
    const job = transfer()
    job.signal.throwIfAborted()
    job.started = true
    const result = await job.put(entry)
    job.signal.throwIfAborted()
    return result
  }

  function watch(job) {
    clearTimeout(job.watch)
    job.watch = setTimeout(() => {
      if (job !== active) return
      job.controller.abort()
      active = undefined
    }, inactiveAfter)
    job.watch.unref()
  }

  function read(route, value, begin) {
    const failure = { route, ok: false }
    if (!transport) return failure
    if (route === start) {
      if (active || !begin || Buffer.byteLength(value) > 128 * 1024) return failure
      let input
      try {
        input = JSON.parse(value)
      } catch {
        return failure
      }
      const ticket = input?.ticket
      if (!Number.isSafeInteger(ticket) || ticket < 1) return failure
      const controller = new AbortController()
      const signal = AbortSignal.any([controller.signal, transport.stop.signal])
      if (signal.aborted) return failure
      const put = importUpload(transport.record, { signal }, transport.checkMachine)
      const job = { ticket, controller, signal, put, count: 0, last: now() }
      active = job
      const uncertain = { ok: false, create_status: "unconfirmed" }
      Promise.resolve()
        .then(() =>
          begin(
            input,
            () => signal.aborted,
            () => {
              job.count++
              job.last = now()
            },
            signal
          )
        )
        .then((result) => {
          if (
            result?.ticket === ticket &&
            states.has(result.status) &&
            result.ok === (result.status === "imported") &&
            result.count === job.count &&
            (!result.ok || job.count > 0)
          )
            job.result = { ok: result.ok, create_status: result.status }
          else job.result = uncertain
        })
        .catch(() => {
          job.result = uncertain
        })
    } else {
      if ((route !== cancel && route !== progress) || !active || value !== String(active.ticket))
        return failure
      const time = now()
      if (!active.result && (route === cancel || time - active.last >= stalledAfter))
        active.controller.abort()
      if (active.signal.aborted && !active.result) {
        active.stopping ??= time
        if (time - active.stopping >= drainFor) {
          const partial = active.started || active.count > 0
          active.result = { ok: false, create_status: partial ? "unconfirmed" : "cancelled" }
        }
      }
    }
    const result = { route, create_ticket: active.ticket, import_count: active.count }
    if (!active.result) {
      watch(active)
      return { ...result, ok: true, waiting: true }
    }
    clearTimeout(active.watch)
    const outcome = active.result
    active = undefined
    return { ...result, ...outcome }
  }

  return { upload, read, busy: () => !!active, stopped: () => active?.signal.aborted ?? true }
}
