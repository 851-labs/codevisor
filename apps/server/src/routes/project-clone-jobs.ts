import type { ServerResponse } from "node:http"

import type { Project, ProjectCloneProgress } from "@codevisor/api"

import { HttpFailure, writeJson, type CodevisorServerServices } from "../server-context.js"

type CloneState =
  | { readonly state: "running"; readonly progress?: ProjectCloneProgress }
  | { readonly state: "completed"; readonly project: Project }
  | { readonly state: "failed"; readonly cause: unknown }

interface CloneJob {
  result: CloneState
}

const results = new WeakMap<CodevisorServerServices, Map<string, CloneJob>>()
const resultRetentionMs = 10 * 60 * 1000

export const startCloneJob = (
  services: CodevisorServerServices,
  id: string,
  clone: (progress: (value: ProjectCloneProgress) => void) => Promise<Project>
): void => {
  const jobs = results.get(services) ?? new Map<string, CloneJob>()
  results.set(services, jobs)
  const key = id.toLowerCase()
  if (jobs.get(key)?.result.state === "running")
    throw new HttpFailure(409, "This project is already being cloned", "in_progress")

  const job: CloneJob = { result: { state: "running" } }
  jobs.set(key, job)
  const finish = (state: CloneState) => {
    job.result = state
    setTimeout(() => {
      if (jobs.get(key) === job) jobs.delete(key)
    }, resultRetentionMs).unref()
  }
  const pending = clone((progress) => {
    job.result = { state: "running", progress }
  })
  void pending.then(
    (project) => finish({ state: "completed", project }),
    (cause: unknown) => finish({ state: "failed", cause })
  )
}

export const readCloneJob = (
  services: CodevisorServerServices,
  id: string,
  response: ServerResponse
): void => {
  const result = results.get(services)?.get(id.toLowerCase())?.result
  if (!result) throw new HttpFailure(404, "No clone found for this project")
  if (result.state === "failed") throw result.cause
  response.setHeader("Cache-Control", "no-store")
  if (result.state === "completed") return writeJson(response, 200, result.project)
  writeJson(response, 202, { cloneId: id, progress: result.progress })
}
