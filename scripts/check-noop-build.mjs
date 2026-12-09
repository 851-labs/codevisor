import { spawn } from "node:child_process"
import { createWriteStream } from "node:fs"
import { mkdir, readFile } from "node:fs/promises"
import { join } from "node:path"
import process from "node:process"
import { fileURLToPath } from "node:url"

import { buildWork, totalSwiftCompiles } from "../packages/devtools/src/xcode-build-log.ts"

const repoRoot = fileURLToPath(new URL("..", import.meta.url))
const platform = process.argv[2] ?? "macos"
const logs = join(repoRoot, "tmp/build/noop-check")

async function build(name) {
  const path = join(logs, `${platform}-${name}.log`)
  console.log(`Building ${platform} (${name}), log: ${path}`)
  const started = Date.now()
  const log = createWriteStream(path)
  const child = spawn("bun", ["scripts/build-native.mjs", platform], {
    cwd: repoRoot,
    env: { ...process.env, CODEVISOR_XCBEAUTIFY: "0" },
    stdio: ["ignore", "pipe", "pipe"]
  })
  child.stdout.pipe(log)
  child.stderr.pipe(log)
  const code = await new Promise((resolve) => child.once("close", resolve))
  await new Promise((resolve) => log.end(resolve))
  if (code !== 0) {
    const text = await readFile(path, "utf8")
    console.error(text.split("\n").slice(-80).join("\n"))
    throw new Error(`the ${name} ${platform} build failed (code ${code}); see ${path}`)
  }
  const work = buildWork(await readFile(path, "utf8"))
  console.log(
    `  ${totalSwiftCompiles(work)} Swift files compiled, ${work.links.length} links, ${((Date.now() - started) / 1000).toFixed(0)}s`
  )
  return work
}

try {
  await mkdir(logs, { recursive: true })
  await build("first")
  const second = await build("second")
  const compiled = totalSwiftCompiles(second)
  if (compiled > 0) {
    console.error(
      `\nA build with no changes compiled ${compiled} Swift files. Something the build reads was rewritten with new timestamps between the two builds.`
    )
    for (const [target, count] of second.swiftCompiles) console.error(`  ${target}: ${count}`)
    for (const line of second.scripts) console.error(`  ran script phase ${line}`)
    process.exitCode = 1
  } else {
    console.log(`\nThe ${platform} build with no changes compiled no Swift.`)
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
}
