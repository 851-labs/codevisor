import { spawn } from "node:child_process"
import { createHash } from "node:crypto"
import { mkdir, rm, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"

import { isPlainRecord } from "@codevisor/api"
import { tarExecutable } from "@codevisor/processes/commands"
import { gitExecutable } from "@codevisor/worktrees"

import { isPathSafe, sanitizeName, SkillsError } from "./skills-store.js"

export { parseSkillSource, type ParsedSkillSource } from "./skills-source.js"

const isArray = (value: unknown): value is ReadonlyArray<unknown> => Array.isArray(value)

export const materializeWellKnownSkills = async (
  sourceUrl: string,
  staging: string
): Promise<void> => {
  const { entries, indexDir } = await discoverWellKnownIndex(sourceUrl)
  for (const entry of entries) {
    await materializeWellKnownEntry(entry, indexDir, staging)
  }
}

const readWellKnownIndex = async (
  indexUrl: string
): Promise<ReadonlyArray<Record<string, unknown>> | undefined> => {
  try {
    const response = await fetch(indexUrl)
    if (!response.ok) return undefined
    const parsed: unknown = await response.json()
    if (!isPlainRecord(parsed) || !isArray(parsed.skills)) return undefined
    return parsed.skills.filter(isPlainRecord)
  } catch {
    return undefined
  }
}

const discoverWellKnownIndex = async (
  sourceUrl: string
): Promise<{ entries: ReadonlyArray<Record<string, unknown>>; indexDir: string }> => {
  const trimmed = sourceUrl.replace(/\/+$/, "")
  const origin = new URL(trimmed).origin
  const bases = [...new Set([trimmed, origin])]
  const wellKnownPaths = [".well-known/agent-skills", ".well-known/skills"]

  let entries: ReadonlyArray<Record<string, unknown>> | undefined
  let indexDir: string | undefined
  for (const base of bases) {
    for (const path of wellKnownPaths) {
      const indexUrl = `${base}/${path}/index.json`
      entries = await readWellKnownIndex(indexUrl)
      if (entries === undefined) continue
      indexDir = `${base}/${path}`
      break
    }
    if (entries !== undefined) break
  }
  if (entries === undefined || indexDir === undefined || entries.length === 0) {
    throw new SkillsError(
      `No skills found at ${sourceUrl} — the site needs a .well-known/agent-skills/index.json`,
      "invalid"
    )
  }
  return { entries, indexDir }
}

const materializeWellKnownEntry = async (
  entry: Record<string, unknown>,
  indexDir: string,
  staging: string
): Promise<void> => {
  const name = typeof entry["name"] === "string" ? entry["name"] : undefined
  if (name === undefined || name === "") return
  const directory = join(staging, sanitizeName(name))
  try {
    const files = entry["files"]
    if (isArray(files)) {
      await materializeLegacyFiles(files, name, indexDir, directory)
      return
    }
    const artifactUrl = typeof entry["url"] === "string" ? entry["url"] : undefined
    if (artifactUrl === undefined) return
    await materializeSkillArtifact(entry, artifactUrl, indexDir, directory)
  } catch {
    await rm(directory, { force: true, recursive: true })
  }
}

const materializeLegacyFiles = async (
  files: ReadonlyArray<unknown>,
  name: string,
  indexDir: string,
  directory: string
): Promise<void> => {
  await mkdir(directory, { recursive: true })
  for (const file of files) {
    if (typeof file !== "string") continue
    await downloadLegacyFile(file, name, indexDir, directory)
  }
}

const downloadLegacyFile = async (
  file: string,
  name: string,
  indexDir: string,
  directory: string
): Promise<void> => {
  const destination = join(directory, file)
  if (!isPathSafe(directory, destination)) return
  const response = await fetch(`${indexDir}/${encodeURIComponent(name)}/${file}`)
  if (!response.ok) throw new Error(`Failed to fetch ${file}`)
  await mkdir(dirname(destination), { recursive: true })
  await writeFile(destination, Buffer.from(await response.arrayBuffer()))
}

const downloadSkillArtifact = async (
  entry: Record<string, unknown>,
  artifactUrl: string,
  indexDir: string
): Promise<Buffer> => {
  const response = await fetch(new URL(artifactUrl, `${indexDir}/`))
  if (!response.ok) throw new Error(`Failed to fetch ${artifactUrl}`)
  const bytes = Buffer.from(await response.arrayBuffer())
  const digest = entry["digest"]
  if (typeof digest === "string" && digest.startsWith("sha256:")) {
    const actual = `sha256:${createHash("sha256").update(bytes).digest("hex")}`
    if (actual !== digest) throw new Error("Artifact digest mismatch")
  }
  return bytes
}

const materializeSkillArtifact = async (
  entry: Record<string, unknown>,
  artifactUrl: string,
  indexDir: string,
  directory: string
): Promise<void> => {
  const bytes = await downloadSkillArtifact(entry, artifactUrl, indexDir)
  await mkdir(directory, { recursive: true })
  if (entry["type"] === "skill-md") {
    await writeFile(join(directory, "SKILL.md"), bytes)
    return
  }
  await extractArchive(bytes, directory)
}

const extractArchive = async (bytes: Buffer, directory: string): Promise<void> => {
  const artifact = join(directory, `.artifact-${randomUUIDForArtifact()}`)
  await writeFile(artifact, bytes)
  try {
    const isZip = bytes[0] === 0x50 && bytes[1] === 0x4b
    const isGzip = bytes[0] === 0x1f && bytes[1] === 0x8b
    if (!isZip && !isGzip) throw new Error("Unsupported archive format")
    const [command, args] =
      isZip && process.platform !== "win32"
        ? ["unzip", ["-q", "-o", artifact, "-d", directory]]
        : [tarExecutable, ["-xf", artifact, "-C", directory]]
    await new Promise<void>((resolvePromise, rejectPromise) => {
      const child = spawn(command, args, { windowsHide: true })
      const stderr: Array<string> = []
      child.stderr.setEncoding("utf8")
      child.stderr.on("data", (chunk: string) => stderr.push(chunk))
      /* v8 ignore next */
      child.on("error", (cause) => rejectPromise(cause))
      child.on("close", (code) => {
        if (code === 0) {
          resolvePromise()
          return
        }
        const reason = stderr.join("").trim()
        /* v8 ignore next */
        rejectPromise(new Error(reason === "" ? `extraction exited with ${code}` : reason))
      })
    })
  } finally {
    await rm(artifact, { force: true })
  }
}

/* v8 ignore next 2 */
const randomUUIDForArtifact = (): string =>
  createHash("sha256").update(process.hrtime.bigint().toString()).digest("hex").slice(0, 12)

export const cloneSkillSource = (
  url: string,
  ref: string | undefined,
  destination: string
): Promise<void> =>
  new Promise((resolvePromise, rejectPromise) => {
    const args = [
      "clone",
      "--depth",
      "1",
      ...(ref === undefined ? [] : ["--branch", ref]),
      url,
      destination
    ]
    const child = spawn(gitExecutable(), args, {
      env: {
        ...process.env,
        GIT_ASKPASS: "true",
        GIT_SSH_COMMAND: process.env["GIT_SSH_COMMAND"] ?? "ssh -oBatchMode=yes",
        GIT_TERMINAL_PROMPT: "0"
      }
    })
    const stderr: Array<string> = []
    child.stderr.setEncoding("utf8")
    child.stderr.on("data", (chunk: string) => stderr.push(chunk))
    /* v8 ignore next */
    child.on("error", (cause) => rejectPromise(cause))
    child.on("close", (code) => {
      if (code === 0) {
        resolvePromise()
        return
      }
      const reason = stderr.join("").trim()
      /* v8 ignore next */
      rejectPromise(new Error(reason === "" ? `git clone exited with ${code}` : reason))
    })
  })
