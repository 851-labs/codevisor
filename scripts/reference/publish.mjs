import { execFileSync } from "node:child_process"
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import process from "node:process"
import { fileURLToPath } from "node:url"
import { parseArgs } from "node:util"

const branch = "swift-reference"
const readme = `# How the Swift app looks

Pictures of the Swift Mac app on made-up data, from a real window on macOS 27 at 1280 by 820 points. The new client in
\`apps/client\` is compared with them: \`./b compare\` on main fetches this branch by itself.

Those in \`macos-26\` are from a real window on macOS 26 at 1240 by 690 points, where the app looks different.

Never merge this branch. It has no history in common with main. \`scripts/reference/README.md\` on main says how the
pictures are made.
`

const { values: options } = parseArgs({
  options: { input: { type: "string", default: "tmp/reference/pictures" } }
})
const root = fileURLToPath(new URL("../..", import.meta.url))
const pictures = resolve(root, options.input)
const scratch = await mkdtemp(join(tmpdir(), "codevisor-reference-branch-"))
const env = { ...process.env, GIT_INDEX_FILE: join(scratch, "index") }
const git = (...words) => execFileSync("git", words, { cwd: root, env, encoding: "utf8" }).trim()

try {
  const parent = fetchBranch()
  if (parent !== undefined) git("read-tree", parent)
  await add(join(scratch, "README.md"), "README.md", readme)
  const files = await readdir(pictures, { recursive: true })
  const names = files.filter((name) => name.endsWith(".png"))
  for (const name of names) addFile(join(pictures, name), name)
  push(git("write-tree"), parent, names.length)
} finally {
  await rm(scratch, { recursive: true, force: true })
}

function fetchBranch() {
  if (git("ls-remote", "--heads", "origin", branch) === "") return undefined
  git("fetch", "--quiet", "origin", branch)
  return git("rev-parse", "FETCH_HEAD")
}

async function add(file, name, text) {
  await writeFile(file, text)
  addFile(file, name)
}

function addFile(file, name) {
  const blob = git("hash-object", "-w", "--no-filters", file)
  git("update-index", "--add", "--cacheinfo", `100644,${blob},${name}`)
}

function push(tree, parent, count) {
  if (parent !== undefined && git("rev-parse", `${parent}^{tree}`) === tree) {
    console.log("Nothing changed")
    return
  }
  const parents = parent === undefined ? [] : ["-p", parent]
  const commit = git(
    "commit-tree",
    tree,
    ...parents,
    "-m",
    `Show ${count} pictures of the Swift app`,
    ...(process.env.REFERENCE_COAUTHOR
      ? ["-m", "Co-Authored-By: " + process.env.REFERENCE_COAUTHOR]
      : [])
  )
  git("push", "--quiet", "--no-verify", "origin", `${commit}:refs/heads/${branch}`)
  console.log(`${branch} is at ${commit}`)
}
