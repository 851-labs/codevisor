import { copyJobFrom, type CopyJob } from "./tree-copy-job.js"
import { copyTree } from "./tree-copy.js"
import { treeBytes } from "./tree-walk.js"

const reportEveryMs = 500

const report = (bytes: number): void => {
  process.stdout.write(`${String(bytes)}\n`)
}

const runJob = async (job: CopyJob): Promise<number> => {
  if (job.kind === "measure") return treeBytes(job.source)

  let copied = 0
  const timer = setInterval(() => report(copied), reportEveryMs)
  await copyTree(job, {
    onBytes: (bytes) => {
      copied += bytes
    }
  }).finally(() => clearInterval(timer))
  return copied
}

process.title = "codevisor-storage"
process.stdin.resume()
process.stdin.on("end", () => process.exit(1))

try {
  report(await runJob(copyJobFrom(process.argv.slice(2))))
  process.stdout.write("", () => process.exit(0))
} catch (error) {
  process.stderr.write(error instanceof Error ? error.message : String(error), () =>
    process.exit(1)
  )
}
