// Windows permits renaming a running program, but not replacing its bytes.
// Leave the running image alone until a later build can remove it.
import { readdirSync, renameSync, unlinkSync } from "node:fs"
import { join } from "node:path"

const next = process.argv[2]
const client = join("build", "client.exe")
const locked = (error) => ["EACCES", "EPERM", "EBUSY"].includes(error.code)

for (const name of readdirSync("build")) {
  if (!/^client-running-[0-9]+-[0-9]+\.exe$/.test(name)) continue
  try {
    unlinkSync(join("build", name))
  } catch (error) {
    if (!locked(error) && error.code !== "ENOENT") throw error
  }
}

try {
  renameSync(next, client)
} catch (error) {
  if (!locked(error)) throw error
  const running = join("build", "client-running-" + process.pid + "-" + Date.now() + ".exe")
  renameSync(client, running)
  try {
    renameSync(next, client)
  } catch (failure) {
    renameSync(running, client)
    throw failure
  }
}
