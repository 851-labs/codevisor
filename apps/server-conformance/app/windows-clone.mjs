import { execFileSync, spawnSync } from "node:child_process"
import { writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { pathToFileURL } from "node:url"

const { REAL_GIT, REMOTE, REPOSITORY } = process.env
const args = process.argv.slice(2)
if (args.includes("clone")) {
  const base = dirname(REMOTE)
  if (Object.values(process.env).some((value) => value?.includes("clone-token"))) {
    throw new Error("Clone token in the Git environment")
  }
  writeFileSync(join(base, "clone.env"), "GIT_ALLOW_PROTOCOL=" + process.env.GIT_ALLOW_PROTOCOL)
  const answer = execFileSync(REAL_GIT, ["credential", "fill"], {
    input: "protocol=https\nhost=github.com\npath=team/shop\n\n"
  })
  writeFileSync(join(base, "credential"), answer)
  process.env.GIT_ALLOW_PROTOCOL = "file"
  args.unshift("-c", "url." + pathToFileURL(REMOTE).href + ".insteadOf=" + REPOSITORY)
}
process.exitCode = spawnSync(REAL_GIT, args, { stdio: "inherit" }).status ?? 1
