import { spawnSync } from "node:child_process"
import { existsSync, linkSync, lstatSync, readFileSync, renameSync, rmSync } from "node:fs"
import { basename, dirname, extname, join, resolve } from "node:path"
import { parseArgs } from "node:util"

export function frameOptions(args, record) {
  const { values } = parseArgs({
    args,
    options: {
      worktree: { type: "boolean" },
      tab: { type: "string" },
      preview: { type: "boolean" },
      worked: { type: "string" },
      tools: { type: "boolean" },
      "above-bottom": { type: "string" },
      "hide-sidebar": { type: "boolean" },
      inspector: { type: "boolean" },
      dark: { type: "boolean" },
      size: { type: "string", default: "1280x820" },
      scale: { type: "string", default: "1" },
      layout: { type: "string" },
      output: { type: "string" },
      "no-build": { type: "boolean" }
    }
  })
  if (!values.worktree || !record) {
    throw new Error("Rendering needs --worktree and this checkout's running bun run dev.")
  }
  const file = values.tab?.startsWith("file:") ? values.tab.slice(5) : undefined
  for (const [option, id] of [
    ["tab", file ?? values.tab],
    ["worked", values.worked]
  ]) {
    if (id !== undefined && !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id)) {
      throw new Error(`Expected a UUID for --${option}.`)
    }
  }
  if (values.inspector && !values.tab) throw new Error("--inspector needs --tab.")
  if (values.preview && !file) throw new Error("Preview needs a Markdown file tab.")
  if ((!values.tab || file) && (values.worked || values["above-bottom"] !== undefined)) {
    throw new Error("Chat reading controls need a chat tab.")
  }
  if (values.tools && !values.worked) throw new Error("--tools needs --worked.")
  const offset = values["above-bottom"] ?? "0"
  if (!/^\d{1,4}$/.test(offset) || Number(offset) > 4096) {
    throw new Error("Choose --above-bottom between 0 and 4096 points.")
  }
  const size = /^(\d{3,4})x(\d{3,4})$/.exec(values.size)
  const width = Number(size?.[1])
  const height = Number(size?.[2])
  if (!size || width < 420 || height < 320 || width > 2560 || height > 1600) {
    throw new Error("Choose --size between 420x320 and 2560x1600.")
  }
  if (!/^[12]$/.test(values.scale)) throw new Error("Choose --scale 1 or 2.")
  const output = resolve(values.output ?? "")
  if (extname(output) !== ".png" || existsSync(output))
    throw new Error("Choose a new --output PNG.")
  if (!lstatSync(dirname(output)).isDirectory())
    throw new Error("Choose an existing output directory.")
  const { origin, pid, bootId } = record
  const port = Number(new URL(origin).port)
  return {
    build: !values["no-build"],
    layout: values.layout == null ? undefined : resolve(values.layout),
    spec: {
      port,
      pid,
      bootId,
      ...(file ? { file } : { tab: values.tab }),
      ...(values.preview ? { preview: true } : {}),
      worked: values.worked,
      tools: !!values.tools,
      aboveBottom: Number(offset),
      sidebar: !values["hide-sidebar"],
      inspector: !!values.inspector,
      dark: !!values.dark,
      width,
      height,
      scale: Number(values.scale),
      output
    }
  }
}

export function renderFrame(args, record, cwd, binary, compile) {
  if (!["darwin", "linux"].includes(process.platform))
    throw new Error("Frames need macOS or Linux.")
  const { build, spec, layout = join(cwd, "dimensions.json") } = frameOptions(args, record)
  const info = lstatSync(layout)
  if (!info.isFile() || info.size > 4096) throw new Error("Expected a small layout JSON file.")
  const dimensions = JSON.parse(readFileSync(layout, "utf8"))
  const renderer = binary + "-frame"
  if (build) {
    compile()
    const pending = renderer + "-" + process.pid
    linkSync(binary, pending)
    try {
      renameSync(pending, renderer)
    } finally {
      rmSync(pending, { force: true })
    }
  }
  if (!lstatSync(renderer, { throwIfNoEntry: false })?.isFile()) {
    throw new Error("Run frame without --no-build to prepare the renderer.")
  }
  const result = spawnSync(renderer, ["--render-frame"], {
    cwd,
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      TMPDIR: process.env.TMPDIR,
      CODEVISOR_DESKTOP_WORKTREE: basename(resolve(cwd, "../..")) || "Development",
      LANG: process.env.LANG
    },
    input: JSON.stringify({ ...spec, dimensions }),
    stdio: ["pipe", "inherit", "inherit"],
    timeout: 90000
  })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error("Could not render the worktree frame.")
  console.log(spec.output)
}
