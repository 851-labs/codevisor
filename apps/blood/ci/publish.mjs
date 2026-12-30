import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { writeFileSync } from "node:fs"
import { join, resolve } from "node:path"

import { verifyDigest } from "./verify.mjs"

const repo = "851-labs/codevisor"
const mac = "Codevisor-Blood-macOS-arm64.zip"
const localMac = "Codevisor-Blood-Local-macOS-arm64.zip"
const windows = "Codevisor-Blood-Windows-x64.zip"
const checksums = "SHA256SUMS"

function release(env, product) {
  if (
    env.GITHUB_REPOSITORY !== repo ||
    env.GITHUB_EVENT_NAME !== "workflow_dispatch" ||
    env.GITHUB_REF !== "refs/heads/main" ||
    env.GITHUB_REF_PROTECTED !== "true" ||
    !/^[a-f0-9]{40}$/.test(env.GITHUB_SHA) ||
    !/^[1-9]\d*$/.test(env.GITHUB_RUN_ID) ||
    !/^[1-9]\d*$/.test(env.GITHUB_RUN_ATTEMPT)
  )
    throw new Error("Only a manual release from protected main is allowed")
  const tag = `blood-${product}-${env.GITHUB_RUN_ID}`
  const commit = env.GITHUB_SHA
  return { tag, commit }
}

function manifest(root, env, product) {
  const inputs =
    product === "local"
      ? [["mac", localMac, env.MAC_SHA256]]
      : [
          ["mac", mac, env.MAC_SHA256],
          ["windows", windows, env.WINDOWS_SHA256]
        ]
  const files = []
  const hashes = new Map()
  for (const [folder, name, digest] of inputs) {
    const path = join(root, folder, name)
    verifyDigest(path, digest)
    hashes.set(name, digest)
    files.push(path)
  }
  const text = Array.from(hashes, ([name, digest]) => `${digest}  ${name}\n`).join("")
  const sum = join(root, checksums)
  writeFileSync(sum, text, { flag: "wx" })
  hashes.set(checksums, createHash("sha256").update(text).digest("hex"))
  return { files: [...files, sum], hashes }
}

function check(result, expected, hashes, draft) {
  if (
    result.tag_name !== expected.tag ||
    result.target_commitish !== expected.commit ||
    result.draft !== draft ||
    result.prerelease !== true ||
    !Array.isArray(result.assets) ||
    result.assets.length !== hashes.size
  )
    throw new Error("Unexpected Blood release")
  const pending = new Map(hashes)
  for (const asset of result.assets) {
    if (
      asset.state !== "uploaded" ||
      !pending.has(asset.name) ||
      asset.digest !== "sha256:" + pending.get(asset.name)
    )
      throw new Error("Unexpected Blood release asset")
    pending.delete(asset.name)
  }
}

function localNotes(commit) {
  return [
    "Try this experimental client with local Codevisor workspaces on Apple silicon running macOS 15 or newer. The app is Developer ID signed, notarized and stapled.",
    "Unzip the archive and open Codevisor Blood. Start the usual Codevisor app first so its local server is running. You can also open an offline sample.",
    "**Connect Read-Only** is the default for browsing. Choose **Connect and Allow Changes** for interactive mode. You can send real prompts and change local workspaces, so try a test workspace first. Some changes in Settings sync to other machines.",
    "For supported text files in interactive mode, choose **Save** to update the original. **Save a Copy…** exports a separate file in either mode. Blood never autosaves file edits. Interactive mode saves unsent draft text and attachment copies on this Mac. Read-Only keeps drafts in memory.",
    "Only local workspaces are available. Blood is distributed separately from Alpha and Stable. Check the ZIP against SHA256SUMS.",
    `[Source at ${commit.slice(0, 10)}](https://github.com/${repo}/tree/${commit}/apps/blood)`
  ].join("\n\n")
}

function notes(commit) {
  return [
    "Try the Blood client with an offline workspace. Send a sample message, open a file or explore a conversation between two bots. Replies are simulated and the session resets when you quit. No account or server required.",
    "**Mac** — Unzip on Apple silicon running macOS 15 or newer. Open Codevisor Blood. The bundle is Developer ID signed, notarized and stapled.",
    "**Windows** — Extract the ZIP on x64 Windows and run Codevisor Blood.exe. This preview is unsigned. You may need Microsoft's [Visual C++ x64 runtime](https://aka.ms/vc14/vc_redist.x64.exe).",
    "This preview is separate from Codevisor's Alpha and Stable update channels. Check the ZIP downloads against SHA256SUMS.",
    `[Source at ${commit.slice(0, 10)}](https://github.com/${repo}/tree/${commit}/apps/blood)`
  ].join("\n\n")
}

function github(...args) {
  return execFileSync("gh", args, { encoding: "utf8" }).trim()
}

export function publishPreview(options) {
  return publish("preview", options)
}

export function publishLocal(options) {
  return publish("local", options)
}

function publish(product, { env = process.env, root = resolve("dist"), gh = github } = {}) {
  const target = release(env, product)
  const { tag, commit } = target
  const { files, hashes } = manifest(root, env, product)
  const base = `repos/${repo}`
  const tags = JSON.parse(gh("api", `${base}/git/matching-refs/tags/${tag}`))
  const existing = tags.find((ref) => ref.ref === `refs/tags/${tag}`)
  if (existing && (existing.object?.type !== "commit" || existing.object.sha !== commit))
    throw new Error("Unexpected existing tag")
  const releases = JSON.parse(
    gh("api", `${base}/releases?per_page=100`, "--jq", "map({id, tag_name})")
  )
  const matches = releases.filter((entry) => entry.tag_name === tag)
  if (matches.length > 1 || (existing && matches.length === 0))
    throw new Error("Ambiguous Blood release")
  const previous = matches[0]
  if (!previous) {
    gh(
      "release",
      "create",
      tag,
      "--repo",
      repo,
      "--draft",
      "--prerelease",
      "--latest=false",
      "--target",
      commit,
      "--title",
      (product === "local" ? "Codevisor Blood for Mac · " : "Codevisor Blood preview · ") +
        commit.slice(0, 10),
      "--notes",
      product === "local" ? localNotes(commit) : notes(commit),
      ...files
    )
  }
  const { databaseId } = JSON.parse(
    gh("release", "view", tag, "--repo", repo, "--json", "databaseId")
  )
  if (
    !Number.isSafeInteger(databaseId) ||
    databaseId <= 0 ||
    (previous && previous.id !== databaseId)
  )
    throw new Error("Unexpected release ID")
  const details = `${base}/releases/${databaseId}`
  const before = JSON.parse(gh("api", details))
  if (before.draft) {
    check(before, target, hashes, true)
    gh("release", "edit", tag, "--repo", repo, "--draft=false", "--prerelease", "--latest=false")
  }
  check(JSON.parse(gh("api", details)), target, hashes, false)
  const ref = JSON.parse(gh("api", `${base}/git/ref/tags/${tag}`))
  if (ref.object?.type !== "commit" || ref.object.sha !== commit)
    throw new Error("Wrong release commit")
  return `https://github.com/${repo}/releases/tag/${tag}`
}

if (import.meta.main ?? process.argv[1] === import.meta.filename) {
  const args = process.argv.slice(2)
  if (args.length === 0) console.log(publishPreview())
  else if (args.length === 1 && args[0] === "--local") console.log(publishLocal())
  else throw new Error("Unexpected Blood release arguments")
}
