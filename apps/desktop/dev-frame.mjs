import { spawnSync } from "node:child_process"
import { existsSync, linkSync, lstatSync, readFileSync, renameSync, rmSync } from "node:fs"
import { dirname, extname, join, resolve } from "node:path"
import { parseArgs } from "node:util"

export function frameOptions(args, record) {
  const { values } = parseArgs({
    args,
    options: {
      worktree: { type: "boolean" },
      tab: { type: "string" },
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
  if (values.tab !== undefined && !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(values.tab)) {
    throw new Error("Expected a chat UUID for --tab.")
  }
  if (values.inspector && !values.tab) throw new Error("--inspector needs --tab.")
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
      tab: values.tab,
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
