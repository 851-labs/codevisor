import { randomUUID } from "node:crypto"

import { cloneInput } from "./clone-input.mjs"
import { cloneJob } from "./clone-job.mjs"

export function clonePanel({ transport, get, confirm }) {
  let pending

  function resume() {
    if (!pending) return {}
    return { clone_status: { ticket: pending.ticket, phase: "checking" } }
  }

  async function change(request) {
    const { op, url, name, ticket } = request
    const count = Object.keys(request).length
    let step
    if (
      op === "clone" &&
      count === 4 &&
      typeof url === "string" &&
      typeof name === "string" &&
      !pending
    ) {
      try {
        cloneInput({ url, name })
      } catch {
        return { clone_status: { ticket: "", phase: "failed", reason: "invalid_url" } }
      }
      const job = cloneJob({ ...transport, get, confirm })
      pending = { job, ticket: randomUUID() }
      step = () => job.start({ url, name })
    } else if (pending && count === 3 && ticket === pending.ticket) {
      if (op === "checkClone") step = () => pending.job.check()
      if (op === "stopClone") step = () => pending.job.stop()
    }
    if (!step) return undefined
    try {
      const { phase, reason, progress, project_page } = await step()
      const state = { ticket: pending.ticket, phase }
      if (reason) state.reason = reason
      if (progress) {
        state.stage = progress.stage
        if (Number.isFinite(progress.percent)) state.percent = Math.round(progress.percent)
      }
      if (phase === "complete" && project_page) {
        pending = undefined
        return { clone_status: state, project_page }
      }
      if (phase === "failed" || phase === "cancelled") pending = undefined
      return { clone_status: state }
    } catch {
      return resume()
    }
  }

  return { resume, change }
}
