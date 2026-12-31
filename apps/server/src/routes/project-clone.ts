import { randomUUID } from "node:crypto"
import type { IncomingMessage, ServerResponse } from "node:http"
import { basename, dirname } from "node:path"

import type {
  CreateProjectFromGitRequest,
  Project,
  ProjectCloneProgress,
  ProjectEnvFileContent,
  ProjectSetupUpdate,
  UpdateProjectRequest
} from "@codevisor/api"
import {
  CreateProjectFromGitRequest as CreateProjectFromGitRequestSchema,
  ProjectSetupErrorCode,
  repoIdentityKey
} from "@codevisor/api"
import { defaultCloneBaseFolder, type CodevisorDatabaseService } from "@codevisor/db"
import {
  CloneError,
  cloneUrlHost,
  ENV_FILE_MAX_BYTES,
  isEnvFileName,
  isSafeRelativePath,
  parseCloneProgress,
  sameRepository,
  type CheckoutService,
  type CloneDestination,
  type CloneDestinationRequest,
  type GitOutputListener
} from "@codevisor/worktrees"
import { Schema } from "effect"

import {
  appendAndPublish,
  failureMessage,
  HttpFailure,
  readSchema,
  run,
  swallowError,
  writeJson,
  type CodevisorServerConfig,
  type CodevisorServerServices,
  type EventFanout
} from "../server-context.js"
import { requireStorage } from "../storage/storage-connection.js"
import { reachableCloneUrl } from "./project-clone-access.js"
import { startCloneOnNewBranch } from "./project-clone-branch.js"
import { startCloneJob } from "./project-clone-jobs.js"
import { logCloneFailure } from "./project-clone-log.js"
import { cloneDirectoryName, looksLikeGitUrl } from "./project-git-url.js"
import { probeProject } from "./project-probe.js"
import { asBadRequest, gitEnvironment } from "./project-setup-source.js"

interface ActiveSetup {
  readonly controller: AbortController
  readonly repository: string
}

const activeSetups = new Map<string, ActiveSetup>()
const PROGRESS_INTERVAL_MS = 250

export const cancelProjectSetup = (projectId: string): boolean => {
  const setup = activeSetups.get(setupKey(projectId))
  if (setup === undefined) return false
  setup.controller.abort()
  return true
}

export const routeProjectFromGit = async (
  context: ProjectSetupContext,
  request: IncomingMessage,
  response: ServerResponse,
  background: boolean
): Promise<void> => {
  const payload = await readSchema(request, CreateProjectFromGitRequestSchema)
  if (background) {
    const id = payload.id ?? randomUUID()
    startCloneJob(context.services, id, async (progress) => {
      const setup = await setUpProjectFromGit({ ...context, progress }, { ...payload, id })
      return probeProject(context.services.checkouts, context.serverId, setup.project)
    })
    return writeJson(response, 202, { cloneId: id })
  }
  const setUp = await setUpProjectFromGit(context, payload)
  const project = await probeProject(context.services.checkouts, context.serverId, setUp.project)
  writeJson(response, setUp.adopted ? 200 : 201, project)
}

export interface ProjectSetupContext {
  readonly progress?: (progress: ProjectCloneProgress) => void
  readonly services: CodevisorServerServices
  readonly fanout: EventFanout
  readonly serverId: string
  readonly worktreeNameStyle: CodevisorServerConfig["worktreeNameStyle"]
}

export interface ProjectSetUp {
  readonly project: Project
  readonly adopted: boolean
}

export const setUpProjectFromGit = async (
  context: ProjectSetupContext,
  payload: CreateProjectFromGitRequest
): Promise<ProjectSetUp> => {
  const clone = cloneRequest(payload)
  const id = payload.id ?? randomUUID()
  assertNotSettingUp(clone.repository, id)
  const setup = beginSetup(context, clone, id)
  try {
    const environment = await gitEnvironment(context.services)
    const existing = await existingProjectFor(context.services, context.serverId, clone.repoUrl)
    if (setup.controller.signal.aborted) throw new CloneError("Clone cancelled", "cancelled")
    if (existing !== undefined) return await adoptExistingProject(context, clone, existing)
    return await cloneNewProject(context, clone, environment, setup)
  } finally {
    activeSetups.delete(setupKey(id))
  }
}

interface CloneRequest {
  readonly payload: CreateProjectFromGitRequest
  readonly repoUrl: string
  readonly name: string
  readonly envFiles: ReadonlyArray<ProjectEnvFileContent>
  readonly repository: string
}

interface ExistingProject {
  readonly project: Project
  readonly folderPath: string
}

interface CloneSetup {
  readonly projectId: string
  readonly controller: AbortController
  readonly publish: ProjectSetupPublisher
  readonly startedAt: number
}

const cloneRequest = (payload: CreateProjectFromGitRequest): CloneRequest => {
  const repoUrl = requireGitUrl(payload)
  const name = requireProjectName(payload, repoUrl)
  const envFiles = payload.envFiles ?? []
  assertWritableEnvFiles(envFiles)
  return { payload, repoUrl, name, envFiles, repository: repoIdentityKey(repoUrl) ?? repoUrl }
}

const requireGitUrl = (payload: CreateProjectFromGitRequest): string => {
  const repoUrl = payload.url.trim()
  if (!looksLikeGitUrl(repoUrl)) {
    throw new HttpFailure(400, `Not a git URL: ${payload.url}`, "invalid_url")
  }
  return repoUrl
}

const requireProjectName = (payload: CreateProjectFromGitRequest, repoUrl: string): string => {
  const name = payload.name?.trim() || cloneDirectoryName(repoUrl)
  if (isMissingName(name)) {
    throw new HttpFailure(
      400,
      "Could not derive a project name from the URL; pass one explicitly",
      "invalid_url"
    )
  }
  return name
}

const isMissingName = (name: string | undefined): name is "" | undefined =>
  name === undefined || name.length === 0

const adoptExistingProject = async (
  context: ProjectSetupContext,
  clone: CloneRequest,
  existing: ExistingProject
): Promise<ProjectSetUp> => {
  const { project, folderPath } = existing
  await writeEnvFiles(context.services.checkouts, folderPath, clone.envFiles)
  const publishSetup = makeProjectSetupPublisher(
    context.services.db,
    context.fanout,
    clone.payload.id ?? project.id,
    clone.repoUrl
  )
  await publishSetup({ state: "completed", folderPath, durationMs: 0 })
  return { project, adopted: true }
}

const assertNotSettingUp = (repository: string, id: string): void => {
  if (activeSetups.has(setupKey(id)) || isSettingUp(repository)) {
    throw new HttpFailure(
      409,
      "This repository is already being set up on this machine",
      "in_progress"
    )
  }
}

export const isAnyProjectSettingUp = (): boolean => activeSetups.size > 0

const isSettingUp = (repository: string): boolean =>
  [...activeSetups.values()].some((setup) => setup.repository === repository)

const cloneNewProject = async (
  context: ProjectSetupContext,
  clone: CloneRequest,
  environment: NodeJS.ProcessEnv,
  setup: CloneSetup
): Promise<ProjectSetUp> => {
  const { checkouts } = context.services
  requireStorage()
  let createdFolder: string | undefined
  try {
    await setup.publish({ state: "started" })
    const destination = await chooseDestination(checkouts, {
      name: clone.name,
      repoUrl: clone.repoUrl,
      homeRelativePath: clone.payload.homeRelativePath,
      baseFolder: defaultCloneBaseFolder(),
      env: environment
    })
    let clonedUrl = clone.repoUrl
    if (!destination.adopt) {
      await setup.publish({ state: "progress", progress: { stage: "connecting" } })
      clonedUrl = await reachableCloneUrl(
        checkouts,
        clone.repoUrl,
        environment,
        setup.controller.signal
      )
      await checkouts.createDirectory(dirname(destination.path))
      createdFolder = destination.path
      await cloneAndLog(
        checkouts,
        clonedUrl,
        destination.path,
        cloneOutputPublisher(setup.publish),
        environment,
        setup.controller.signal
      )
      if (clone.payload.startsOnNewBranch === true) {
        await startCloneOnNewBranch(checkouts, destination.path, {
          worktreeBase: clone.payload.worktreeBase,
          worktreeNameStyle: context.worktreeNameStyle,
          environment
        })
      }
    }
    if (clone.envFiles.length > 0) {
      await setup.publish({ state: "progress", progress: { stage: "copying" } })
      await writeEnvFiles(checkouts, destination.path, clone.envFiles)
    }
    const created = await run(
      context.services.db.createProject({
        id: setup.projectId,
        folderPath: destination.path,
        name: clone.name,
        repoUrl: clonedUrl
      })
    )
    const project = await run(
      context.services.db.updateProject(created.id, inheritedSettings(clone.payload))
    )
    createdFolder = undefined
    await setup.publish(completedUpdate(destination.path, setup.startedAt))
    await appendAndPublish(
      context.services.db,
      context.fanout,
      "project.created",
      project.id,
      project
    )
    return { project, adopted: false }
  } catch (cause) {
    await setup.publish(failedUpdate(cause, clone.repoUrl, setup.startedAt))
    if (createdFolder !== undefined) await checkouts.removeDirectory(createdFolder)
    throw cause
  }
}

const beginSetup = (
  context: ProjectSetupContext,
  clone: CloneRequest,
  projectId: string
): CloneSetup => {
  const controller = new AbortController()
  activeSetups.set(setupKey(projectId), { controller, repository: clone.repository })
  const send = makeProjectSetupPublisher(
    context.services.db,
    context.fanout,
    projectId,
    clone.repoUrl
  )
  const publish: ProjectSetupPublisher = (detail) => {
    if (detail.progress) context.progress?.(detail.progress)
    return send(detail)
  }
  return { projectId, controller, publish, startedAt: Date.now() }
}

const setupKey = (projectId: string): string => projectId.toLowerCase()

const inheritedSettings = (payload: CreateProjectFromGitRequest): UpdateProjectRequest => ({
  ...(payload.worktreeBase === undefined ? {} : { worktreeBase: payload.worktreeBase }),
  ...(payload.defaultRunLocation === undefined
    ? {}
    : { defaultRunLocation: payload.defaultRunLocation })
})

const completedUpdate = (folderPath: string, startedAt: number): ProjectSetupDetail => ({
  state: "completed",
  folderPath,
  durationMs: Date.now() - startedAt
})

const failedUpdate = (cause: unknown, repoUrl: string, startedAt: number): ProjectSetupDetail => {
  const code = hasErrorCode(cause) ? setupErrorCode(cause.code) : /* v8 ignore next */ undefined
  const host = cloneUrlHost(repoUrl)
  return {
    state: "failed",
    message: failureMessage(cause),
    ...(code === undefined ? {} : { code }),
    ...(host === undefined ? {} : { host }),
    durationMs: Date.now() - startedAt
  }
}

const hasErrorCode = (cause: unknown): cause is CloneError | HttpFailure =>
  cause instanceof CloneError || cause instanceof HttpFailure

const existingProjectFor = async (
  services: CodevisorServerServices,
  serverId: string,
  repoUrl: string
): Promise<ExistingProject | undefined> => {
  const candidates = (await run(services.db.listProjects)).filter((project) =>
    sameRepository(project.repoUrl, repoUrl)
  )
  const localPaths = candidates.flatMap((project) =>
    project.locations
      .filter((location) => location.serverId === serverId)
      .map((location) => location.folderPath)
  )
  const existing = new Set(await services.checkouts.existingDirectories(localPaths))
  for (const project of candidates) {
    const folderPath = project.locations
      .filter((location) => location.serverId === serverId)
      .map((location) => location.folderPath)
      .find((path) => existing.has(path))
    if (folderPath !== undefined) return { project, folderPath }
  }
  return undefined
}

const chooseDestination = async (
  checkouts: CheckoutService,
  request: CloneDestinationRequest
): Promise<CloneDestination> => {
  const destination = await checkouts.chooseCloneDestination(request)
  if (destination !== undefined) return destination

  throw new HttpFailure(
    409,
    `No free folder for ${request.name} in ${request.baseFolder}`,
    "already_exists"
  )
}

const cloneAndLog = (
  checkouts: CheckoutService,
  url: string,
  destination: string,
  onOutput: GitOutputListener,
  env: NodeJS.ProcessEnv,
  signal: AbortSignal
): Promise<void> =>
  checkouts
    .cloneRepository(url, destination, onOutput, env, signal)
    .catch((failure: CloneError) => {
      logCloneFailure(url, failure)
      throw failure
    })

const cloneOutputPublisher = (
  publishSetup: ProjectSetupPublisher
): ((stream: "stdout" | "stderr", line: string) => void) => {
  let lastAt = 0
  let lastStage: ProjectCloneProgress["stage"] | undefined
  return (stream, line) => {
    const progress = parseCloneProgress(line)
    if (progress === undefined) {
      if (line.startsWith("Cloning into")) return
      void publishSetup({ state: "log", stream, line }).catch(swallowError)
      return
    }
    const now = Date.now()
    const throttled = progress.stage === lastStage && progress.percent !== 100
    if (throttled && now - lastAt < PROGRESS_INTERVAL_MS) return
    lastAt = now
    lastStage = progress.stage
    void publishSetup({ state: "progress", progress }).catch(swallowError)
  }
}

const assertWritableEnvFiles = (files: ReadonlyArray<ProjectEnvFileContent>): void => {
  for (const file of files) {
    if (!isSafeRelativePath(file.path) || !isEnvFileName(basename(file.path))) {
      throw new HttpFailure(400, `Not an env file path: ${file.path}`)
    }
    if (Buffer.byteLength(file.contents, "utf8") > ENV_FILE_MAX_BYTES) {
      throw new HttpFailure(400, `Env file is too large: ${file.path}`)
    }
  }
}

const writeEnvFiles = (
  checkouts: CheckoutService,
  root: string,
  files: ReadonlyArray<ProjectEnvFileContent>
): Promise<void> => checkouts.writeEnvFiles(root, files).catch(asBadRequest)

const isSetupErrorCode = Schema.is(ProjectSetupErrorCode)

const setupErrorCode = (code: string | undefined): ProjectSetupUpdate["code"] =>
  isSetupErrorCode(code) ? code : undefined

type ProjectSetupDetail = Partial<ProjectSetupUpdate> & { state: ProjectSetupUpdate["state"] }

type ProjectSetupPublisher = (detail: ProjectSetupDetail) => Promise<void>

const makeProjectSetupPublisher = (
  db: CodevisorDatabaseService,
  fanout: EventFanout,
  projectId: string,
  repoUrl: string
): ProjectSetupPublisher => {
  let chain: Promise<void> = Promise.resolve()
  return (detail) => {
    const update: ProjectSetupUpdate = {
      projectId,
      url: repoUrl,
      ...detail
    }
    const next = chain.then(async () => {
      await appendAndPublish(db, fanout, "project.setup", projectId, update)
    })
    /* v8 ignore next */
    chain = next.catch(() => undefined)
    return next
  }
}
