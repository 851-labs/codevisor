import { spawnSync } from "node:child_process"
import { lstatSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

export const frameOptions = {
  tab: { type: "string" },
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
  if (values.tab == null && !values.inspector) return frame
  if (!values.worktree || !values.tab)
    throw new Error("Choose a worktree tab with --worktree --tab")
  const candidates = navigation.workspaces
    .flatMap((workspace) => [workspace.home, ...workspace.tabs])
    .filter((tab) => tab?.id === values.tab)
  const [tab] = candidates
  if (candidates.length !== 1 || !["file", "chat"].includes(tab.kind ?? "chat"))
    throw new Error("Choose one active chat or file")
  if (values.inspector && !tab.folder) throw new Error("This tab has no local checkout")
  frame.page = await open(tab.id)
  if (!frame.page.ok || frame.page.route !== tab.id) throw new Error("This tab is unavailable")
  if (values.inspector) {
    frame.folder = await open(tab.folder)
    if (!frame.folder.ok || frame.folder.route !== tab.folder)
      throw new Error("The checkout is unavailable")
  }
  return frame
}

export async function renderFrame(binary, cwd, values, navigation, open) {
  if (!values.output?.endsWith(".png") || lstatSync(values.output, { throwIfNoEntry: false }))
    throw new Error("Specify a new PNG file with --output")
  const frame = await frameData(values, navigation, open)
  const input = JSON.stringify(frame) + "\n"
  if (Buffer.byteLength(input) >= 2 ** 20) throw new Error("Worktree snapshot too large")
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
