import { execFileSync, spawnSync } from "node:child_process"
import { appendFile, mkdir, mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

import { changesAlpha, filesBetween } from "./release-paths.mjs"

export const BUILD_WORKFLOW = ".github/workflows/build.yml"
export const PROVENANCE_ARTIFACT = "codevisor-release-provenance"
export const PROVENANCE_ASSET = "release-provenance.json"
export const TESTFLIGHT_UPLOAD_ASSET = "ios-testflight-upload.json"
export const TESTFLIGHT_ASSET = "ios-testflight-build.json"
export const BUILD_NUMBER_OFFSET = 1000
const SERVER_TARGETS = ["darwin-arm64", "darwin-x64", "linux-arm64", "linux-x64"]
const ALPHA_TAG = /^v(\d+\.\d+\.\d+)-alpha\.([1-9]\d*)$/

export function alphaBuildNumber(runNumber) {
  return Number(runNumber) + BUILD_NUMBER_OFFSET
}

export function alphaTag({ version, build }) {
  return `v${version}-alpha.${build}`
}

export function verifyAlphaProvenance(workflowRun, provenance, repository) {
  assertSuccessfulBuildRun(workflowRun, repository)
  const build = String(provenance.build_number ?? "")
  assertMatchingAlphaProvenance(workflowRun, provenance, build)
  const identity = {
    version: provenance.version,
    build,
    windows_server: provenance.windows_server === true,
    linux_runner: provenance.linux_runner === true,
    source_sha: provenance.source_sha,
    run_id: String(workflowRun.id),
    ghostty_stamp: provenance.ghostty_stamp
  }
  return { ...identity, tag: alphaTag(identity) }
}

function assertSuccessfulBuildRun(workflowRun, repository) {
  if (
    workflowRun.repository?.full_name !== repository ||
    workflowRun.head_repository?.full_name !== repository ||
    workflowRun.path !== BUILD_WORKFLOW ||
    workflowRun.head_branch !== "main" ||
    !["push", "schedule", "workflow_dispatch"].includes(workflowRun.event) ||
    workflowRun.status !== "completed" ||
    workflowRun.conclusion !== "success"
  )
    throw new Error(
      `Run ${workflowRun.id} is not a successful Build run on this repository's main.`
    )
}

function assertMatchingAlphaProvenance(workflowRun, provenance, build) {
  if (
    provenance.channel !== "alpha" ||
    (provenance.windows_server !== undefined && provenance.windows_server !== true) ||
    (provenance.linux_runner !== undefined && provenance.linux_runner !== true) ||
    !/^\d+\.\d+\.\d+$/.test(provenance.version ?? "") ||
    !/^[1-9]\d*$/.test(build) ||
    build !== String(alphaBuildNumber(workflowRun.run_number)) ||
    String(provenance.run_id) !== String(workflowRun.id) ||
    !/^[0-9a-f]{40}$/.test(provenance.source_sha ?? "") ||
    provenance.source_sha !== workflowRun.head_sha ||
    !/^[0-9a-f]{40}-[0-9a-f]{16}$/.test(provenance.ghostty_stamp ?? "")
  )
    throw new Error(`The provenance of run ${workflowRun.id} does not match the run.`)
}

export function releaseAssetNames({ ghostty_stamp, windows_server, linux_runner }) {
  const targets = windows_server ? [...SERVER_TARGETS, "windows-x64"] : SERVER_TARGETS
  const files = [
    "Codevisor-macOS-arm64.zip",
    "Codevisor-arm64.dmg",
    ...targets.map((target) => `codevisor-server-${target}.tar.gz`),
    `GhosttyKit-${ghostty_stamp}.tar.gz`
  ]
  if (linux_runner) {
    for (const arch of ["x64", "arm64"])
      for (const part of ["", "-net", "-node", "-media"])
        files.push(`codevisor-runner${part}-linux-${arch}.tar.gz`)
  }
  return [...files.flatMap((file) => [file, `${file}.sha256`]), PROVENANCE_ASSET]
}

export function isPublishedRelease(release, identity) {
  if (!release || release.isDraft || !release.isPrerelease) return false
  const names = new Set(release.assets.map((asset) => asset.name))
  return releaseAssetNames(identity).every((name) => names.has(name))
}

export function pendingPublication(release, identity) {
  const macos = !isPublishedRelease(release, identity)
  const ios = macos || !release.assets.some((asset) => asset.name === TESTFLIGHT_ASSET)
  return { macos, ios }
}

export function parseRemoteTags(output) {
  const tags = new Map()
  for (const line of output.split("\n").filter(Boolean)) {
    const [sha, ref] = line.split("\t")
    const peeled = ref.endsWith("^{}")
    const name = ref.replace(/^refs\/tags\//, "").replace(/\^\{\}$/, "")
    if (peeled || !tags.has(name)) tags.set(name, sha)
  }
  return tags
}

export function alphaTagStep(tags, identity) {
  const tagCommit = tags.get(identity.tag)
  if (!tagCommit) return "create"
  if (tagCommit === identity.source_sha) return "keep"
  throw new Error(`${identity.tag} points to ${tagCommit}, not ${identity.source_sha}.`)
}

export function newestAlphaTag(tags) {
  const builds = tags
    .map((tag) => ALPHA_TAG.exec(tag))
    .filter(Boolean)
    .toSorted((a, b) => Number(b[2]) - Number(a[2]))
  return builds[0]?.[0]
}

export function publicationOf(identity, { release, findSame }) {
  const pending = pendingPublication(release, identity)
  const same = pending.macos ? findSame() : undefined
  return same ? { macos: false, ios: false, same } : pending
}

export function newestPublishedBefore(releases, build) {
  return releases
    .filter(({ tagName, isDraft }) => !isDraft && Number(ALPHA_TAG.exec(tagName)?.[2]) < build)
    .map(({ tagName }) => tagName)
    .toSorted((a, b) => Number(ALPHA_TAG.exec(b)[2]) - Number(ALPHA_TAG.exec(a)[2]))[0]
}

export function unchangedSince(identity, tags) {
  const list = ["release", "list", "--limit", "50", "--json", "tagName,isDraft"]
  const published = newestPublishedBefore(JSON.parse(run("gh", list)), Number(identity.build))
  const commit = published && tags.get(published)
  if (!commit) return undefined
  return filesBetween(commit, identity.source_sha).some(changesAlpha) ? undefined : published
}

function run(command, args, options = {}) {
  return execFileSync(command, args, { encoding: "utf8", ...options }).trim()
}

function succeeds(command, args) {
  try {
    execFileSync(command, args, { stdio: "ignore" })
    return true
  } catch {
    return false
  }
}

export function releaseView(tag) {
  const args = ["release", "view", tag, "--json", "isDraft,isPrerelease,assets"]
  const result = spawnSync("gh", args, { encoding: "utf8", timeout: 60_000 })
  if (result.status === 0) return JSON.parse(result.stdout)
  if (result.stderr?.trim() === "release not found") return undefined
  throw new Error(`Cannot view GitHub release ${tag}. Check repository access before retrying.`)
}

async function readProvenance(directory) {
  return JSON.parse(await readFile(join(directory, PROVENANCE_ASSET), "utf8"))
}

function verifiedIdentity(repository, runId, provenance) {
  const workflowRun = JSON.parse(run("gh", ["api", `repos/${repository}/actions/runs/${runId}`]))
  const identity = verifyAlphaProvenance(workflowRun, provenance, repository)
  if (!succeeds("git", ["merge-base", "--is-ancestor", identity.source_sha, "HEAD"]))
    throw new Error(`${identity.source_sha} is not on main.`)
  return identity
}

async function writeOutputs(values) {
  const lines = Object.entries(values).map(([key, value]) => `${key}=${value}`)
  console.log(lines.join("\n"))
  if (process.env.GITHUB_OUTPUT)
    await appendFile(process.env.GITHUB_OUTPUT, `${lines.join("\n")}\n`)
}

async function summarize(message) {
  console.log(message)
  if (process.env.GITHUB_STEP_SUMMARY)
    await appendFile(process.env.GITHUB_STEP_SUMMARY, `${message}\n`)
}

function downloadAlphaProvenance(publishedTag, runId, directory) {
  if (
    publishedTag &&
    succeeds("gh", [
      "release",
      "download",
      publishedTag,
      "--pattern",
      PROVENANCE_ASSET,
      "--dir",
      directory
    ])
  )
    return true
  return succeeds("gh", [
    "run",
    "download",
    runId,
    "--name",
    PROVENANCE_ARTIFACT,
    "--dir",
    directory
  ])
}

function remoteTags() {
  return parseRemoteTags(run("git", ["ls-remote", "--tags", "origin"]))
}

function tagRefusal(repository, { tag, source_sha }) {
  const fields = ["-f", `ref=refs/tags/${tag}`, "-f", `sha=${source_sha}`]
  const result = spawnSync("gh", ["api", `repos/${repository}/git/refs`, ...fields], {
    encoding: "utf8",
    timeout: 60_000
  })
  if (result.status === 0) return undefined
  return result.stderr?.trim() || "no answer"
}

async function tagBuild(repository, version, build, sourceSha) {
  const identity = { tag: alphaTag({ version, build }), source_sha: sourceSha }
  if (alphaTagStep(remoteTags(), identity) === "keep") return

  const refusal = tagRefusal(repository, identity)
  if (!refusal) return summarize(`Tagged ${sourceSha} as ${identity.tag}.`)

  await summarize(
    `GitHub did not create ${identity.tag} (${refusal}), so this build cannot become an Alpha. That is expected when main's workflow files changed since ${sourceSha}.`
  )
}

async function next(repository) {
  const [latest] = JSON.parse(
    run("gh", [
      "api",
      `repos/${repository}/actions/workflows/build.yml/runs?branch=main&status=success&per_page=1`
    ])
  ).workflow_runs
  const nothing = { publish_macos: false, publish_ios: false }
  if (!latest) {
    await summarize("No successful Build run on main yet.")
    return writeOutputs(nothing)
  }
  const runId = String(latest.id)
  const build = String(alphaBuildNumber(latest.run_number))
  const tags = remoteTags()
  const publishedTag = [...tags.keys()].find((name) => ALPHA_TAG.exec(name)?.[2] === build)
  const directory = await mkdtemp(join(tmpdir(), "codevisor-alpha-"))
  try {
    const found = downloadAlphaProvenance(publishedTag, runId, directory)
    if (!found) {
      await summarize(`Build run ${runId} was never published and its artifacts expired.`)
      return writeOutputs(nothing)
    }
    const identity = verifiedIdentity(repository, runId, await readProvenance(directory))
    if (tags.has(`v${identity.version}`)) {
      await summarize(`Stable v${identity.version} exists; Alpha ${identity.tag} is not published.`)
      return writeOutputs(nothing)
    }
    if (alphaTagStep(tags, identity) === "create") {
      await summarize(`Build run ${runId} has no tag ${identity.tag}, so it is not published.`)
      return writeOutputs(nothing)
    }
    const pending = publicationOf(identity, {
      release: releaseView(identity.tag),
      findSame: () => unchangedSince(identity, tags)
    })
    if (pending.same) {
      await summarize(
        `Nothing in the Alpha changed since ${pending.same}, so ${identity.tag} is not published.`
      )
      return writeOutputs(nothing)
    }
    if (!pending.macos && !pending.ios) {
      await summarize(`Newest Alpha ${identity.tag} is already published.`)
      return writeOutputs(nothing)
    }
    const parts = [
      pending.macos && "macOS and server release",
      pending.ios && "TestFlight delivery"
    ]
    await summarize(
      `Alpha ${identity.tag} (run ${runId}) needs: ${parts.filter(Boolean).join(", ")}.`
    )
    return writeOutputs({ publish_macos: pending.macos, publish_ios: pending.ios, ...identity })
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

async function verify(repository, target, outputDirectory) {
  const tag = target.commit
    ? newestAlphaTag(
        run("git", ["tag", "--points-at", target.commit, "--list", "v*-alpha.*"]).split("\n")
      )
    : target.tag
  if (!tag || !ALPHA_TAG.test(tag))
    throw new Error(
      `No Alpha tag ${target.commit ? `points at ${target.commit}` : `named ${tag}`}.`
    )
  const directory = resolve(outputDirectory ?? (await mkdtemp(join(tmpdir(), "codevisor-alpha-"))))
  await mkdir(directory, { recursive: true })
  if (
    !succeeds("gh", [
      "release",
      "download",
      tag,
      "--pattern",
      PROVENANCE_ASSET,
      "--dir",
      directory,
      "--clobber"
    ])
  )
    throw new Error(`${tag} has no published release with ${PROVENANCE_ASSET}.`)
  const provenance = await readProvenance(directory)
  const identity = verifiedIdentity(repository, provenance.run_id, provenance)
  if (identity.tag !== tag) throw new Error(`${tag} holds the provenance of ${identity.tag}.`)
  const tagCommit = run("git", ["rev-parse", `refs/tags/${tag}^{commit}`])
  if (tagCommit !== identity.source_sha)
    throw new Error(`${tag} points to ${tagCommit}, not ${identity.source_sha}.`)
  if (!isPublishedRelease(releaseView(tag), identity))
    throw new Error(`Alpha ${tag} is not a complete published prerelease.`)
  if (!outputDirectory) await rm(directory, { recursive: true, force: true })
  return writeOutputs(identity)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const repository = process.env.GITHUB_REPOSITORY
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository ?? ""))
    throw new Error("GITHUB_REPOSITORY must identify the repository.")
  const [command, ...args] = process.argv.slice(2)
  if (command === "build-number" && /^[1-9]\d*$/.test(args[0] ?? ""))
    console.log(alphaBuildNumber(args[0]))
  else if (command === "tag" && args.length === 3) await tagBuild(repository, ...args)
  else if (command === "next") await next(repository)
  else if (command === "verify" && args[0] === "--commit" && args[1])
    await verify(repository, { commit: args[1] }, args[2])
  else if (command === "verify" && args[0]) await verify(repository, { tag: args[0] }, args[1])
  else
    throw new Error(
      "Usage: alpha-release.mjs build-number <run> | tag <version> <build> <sha> | next | verify <alpha-tag | --commit SHA> [directory]"
    )
}
