import { randomUUID } from "node:crypto"
import { posix } from "node:path"
import { setTimeout as delay } from "node:timers/promises"

import { validId } from "./records.mjs"

export class WorktreeSetup {
  #job
  #get
  #post
  #wait
  #state = { kind: "new" }

  constructor({ project, server, source, get, post, wait = delay }) {
    const local = validId(project) && validId(server) && directory(source)
    if (!local) throw new Error("Invalid worktree source")

    const id = randomUUID()
    const path = "projects/" + encodeURIComponent(project) + "/worktree-setups"
    this.#job = { id, project, server, source }
    this.#get = () => get(path + "/" + id)
    this.#post = () => post(path, { id })
    this.#wait = wait
  }

  get pending() {
    return this.#state.kind === "pending"
  }

  async prepare() {
    if (this.#state.kind === "completed") return this.#state.worktree
    if (this.#state.kind === "rejected") throw this.#state.error

    const status = await this.#follow()
    if (status.state === "failed") this.#reject(new Error("Worktree setup failed"))

    const worktree = verifiedWorktree(status.worktree, this.#job)
    this.#state = { kind: "completed", worktree }
    return worktree
  }

  async #follow() {
    let status = await this.#initialStatus()
    for (let polls = 0; ; polls++) {
      if (!validStatus(status, this.#job.id)) throw new Error("Invalid worktree setup status")
      if (status.state !== "running") return status
      if (polls >= pollLimit) throw new Error("Worktree setup is still running")

      await this.#wait(pollIntervalMs)
      status = await this.#get()
    }
  }

  async #initialStatus() {
    if (!this.pending) return this.#start()
    try {
      return await this.#get()
    } catch (error) {
      if (error?.status !== 404) throw error
      return this.#start()
    }
  }

  async #start() {
    this.#state = { kind: "pending" }
    try {
      return await this.#post()
    } catch (error) {
      if (definiteRejection(error?.status)) this.#reject(error)
      throw error
    }
  }

  #reject(error) {
    this.#state = { kind: "rejected", error }
    throw error
  }
}

const pollLimit = 60
const pollIntervalMs = 500

function definiteRejection(status) {
  return Number.isInteger(status) && status >= 400 && status < 500 && status !== 408
}

function validStatus(status, id) {
  if (status?.worktreeId !== id) return false
  if (status.state === "running") return exactFields(status, ["worktreeId", "state"])
  if (status.state === "completed") return exactFields(status, ["worktreeId", "state", "worktree"])
  if (status.state !== "failed") return false
  return (
    exactFields(status, ["worktreeId", "state", "message"]) && typeof status.message === "string"
  )
}

const worktreeFields = ["id", "projectId", "serverId", "name", "path", "branch", "createdAt"]

function verifiedWorktree(tree, { id, project, server, source }) {
  if (!exactFields(tree, worktreeFields)) throw new Error("Invalid worktree record")
  const owned = tree.id === id && tree.projectId === project && tree.serverId === server
  if (!owned) throw new Error("Unexpected worktree owner")

  const { path, name, branch, createdAt } = tree
  const checkout = directory(path) && path !== source && posix.basename(path) === name
  if (!checkout) throw new Error("Invalid worktree path")
  if (!validBranch(name, branch)) throw new Error("Invalid worktree branch")
  if (!validTime(createdAt)) throw new Error("Invalid worktree creation time")
  return Object.freeze(tree)
}

function exactFields(value, fields) {
  const record = value !== null && typeof value === "object" && !Array.isArray(value)
  if (!record) return false
  if (Object.keys(value).length !== fields.length) return false
  return fields.every((key) => Object.hasOwn(value, key))
}

function directory(path) {
  return (
    typeof path === "string" &&
    posix.isAbsolute(path) &&
    !path.endsWith("/") &&
    !/[\p{Cc}\p{Cs}]/u.test(path) &&
    posix.normalize(path) === path
  )
}

const nameLimit = 64

function validBranch(name, branch) {
  const slug = name.length <= nameLimit && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name)
  return slug && branch === "codevisor/" + name
}

const timestampLimit = 64
const timestamp =
  /^(\d{4}-\d\d-\d\d)T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/i

function validTime(value) {
  if (typeof value !== "string" || value.length > timestampLimit) return false
  const date = timestamp.exec(value)?.[1]
  if (!date || !Number.isFinite(Date.parse(value))) return false
  return new Date(date).toISOString().startsWith(date)
}
