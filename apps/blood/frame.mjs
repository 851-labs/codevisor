import { spawnSync } from "node:child_process"
import { lstatSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { launchPacket } from "./typography.mjs"

export const frameOptions = {
  tab: { type: "string" },
  preview: { type: "boolean" },
  follow: { type: "string" },
  worked: { type: "string" },
  "above-bottom": { type: "string" },
  tools: { type: "boolean" },
  size: { type: "string", default: "1280x820" },
  scale: { type: "string", default: "1" },
  "hide-sidebar": { type: "boolean" },
  inspector: { type: "boolean" },
  output: { type: "string" }
}

export async function frameData(values, navigation, open) {
  const [w, h] = values.size.split("x").map(Number)
  if (values.size !== w + "x" + h || !Number.isInteger(w) || !Number.isInteger(h))
    throw new Error("Use a window size such as 1280x820")
  if (w < 420 || w > 2560 || h < 320 || h > 1600 || !["1", "2"].includes(values.scale))
    throw new Error("Use 420x320 to 2560x1600 points at scale 1 or 2")
  const frame = {
    navigation,
    width: w,
    height: h,
    scale: Number(values.scale),
    sidebar: !values["hide-sidebar"]
  }
  const offset = values["above-bottom"]
  if (offset != null) {
    if (!/^\d{1,4}$/.test(offset) || Number(offset) > 4096)
      throw new Error("Choose --above-bottom between 0 and 4096 points.")
    if (!values.tab || values.follow != null) throw new Error("Scrolling needs a chat tab.")
    frame.above_bottom = Number(offset)
  }
  if (values.tools && !values.worked)
    throw new Error("Choose an activity with --worked before expanding its tools.")
  if (
    values.tab == null &&
    !values.inspector &&
    !values.preview &&
    values.follow == null &&
    values.worked == null
  )
    return frame
  if (values.worked != null && values.follow != null)
    throw new Error("Choose one activity or file link")
  if (!values.worktree || !values.tab)
    throw new Error("Choose a worktree tab with --worktree --tab")
  const candidates = navigation.workspaces
    .flatMap((workspace) => [workspace.home, ...workspace.tabs])
    .filter((tab) => tab?.id === values.tab)
  const [tab] = candidates
  if (candidates.length !== 1 || !["file", "chat"].includes(tab.kind ?? "chat"))
    throw new Error("Choose one active chat or file")
  if (offset != null && tab.kind === "file") throw new Error("Scrolling needs a chat tab.")
  if (values.preview) {
    if (tab.kind !== "file" || !["md", "markdown", "mdx"].includes(tab.format))
      throw new Error("Preview needs an open Markdown file.")
    frame.preview = true
  }
  if (tab.kind === "file" && values.follow != null && !values.preview)
    throw new Error("Open the Markdown preview before following a file link.")
  if (values.inspector && !tab.folder) throw new Error("This tab has no local checkout")
  frame.page = await open(tab.id)
  if (!frame.page.ok || frame.page.route !== tab.id) throw new Error("This tab is unavailable")
  if (values.worked != null) {
    const hits = frame.page.lines?.filter(
      (line) => !line.user && line.detail?.split(":")[2] === values.worked
    )
    if (hits?.length !== 1) throw new Error("Choose an assistant turn in the selected chat.")
    frame.activity = await open(hits[0].detail)
    if (!frame.activity.ok || frame.activity.route !== hits[0].detail)
      throw new Error("The requested activity is unavailable.")
    if (values.tools) {
      if (!frame.activity.steps?.some((step) => step.labels?.length))
        throw new Error("This activity has no grouped tools.")
      frame.tools = true
    }
  }
  if (values.follow != null) {
    const links = frame.page.links?.filter((link) => link.href === values.follow)
    const dest = links?.[0]?.tab
    if (!tab.folder || links?.length !== 1 || dest?.kind !== "file" || dest.folder !== tab.folder)
      throw new Error("Choose one local link in this chat.")
    frame.follow = values.follow
    frame.file = await open(dest.id)
    if (!frame.file.ok || frame.file.route !== dest.id || typeof frame.file.document !== "string")
      throw new Error("The linked file is unavailable.")
  }
  if (values.inspector) {
    frame.folder = await open(tab.folder)
    if (!frame.folder.ok || frame.folder.route !== tab.folder)
      throw new Error("The checkout is unavailable")
  }
  return frame
}

export async function renderFrame(binary, cwd, values, navigation, open, metal) {
  if (!values.output?.endsWith(".png") || lstatSync(values.output, { throwIfNoEntry: false }))
    throw new Error("Specify a new PNG file with --output")
  const frame = await frameData(values, navigation, open)
  const input = launchPacket(frame, metal) + "\n"
  const scratch = mkdtempSync(join(tmpdir(), "codevisor-blood-frame-"))
  try {
    const path = join(scratch, "frame.png")
    const child = spawnSync(binary, ["--frame", path], {
      cwd,
      input,
      stdio: ["pipe", "inherit", "inherit"]
    })
    if (child.error) throw child.error
    if (child.status !== 0) throw new Error("Frame rendering failed with status " + child.status)
    const data = readFileSync(path)
    if (
      data.readUInt32BE(16) !== frame.width * frame.scale ||
      data.readUInt32BE(20) !== frame.height * frame.scale
    )
      throw new Error("The rendered frame has the wrong scale")
    writeFileSync(values.output, data, { mode: 0o600, flag: "wx" })
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}
