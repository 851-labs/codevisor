import { readdirSync, renameSync, unlinkSync } from "node:fs"
import { join } from "node:path"

const next = process.argv[2]
const dll = process.argv[3] === "screen_channel.dll"
const client = join("build", dll ? "screen_channel.dll" : "client.exe")
const locked = (error) => ["EACCES", "EPERM", "EBUSY"].includes(error.code)

for (const name of readdirSync("build")) {
  if (!/^(client|screen)-running-[0-9]+-[0-9]+\.(exe|dll)$/.test(name)) continue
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
  const suffix = "-running-" + process.pid + "-" + Date.now()
  const running = join("build", dll ? "screen" + suffix + ".dll" : "client" + suffix + ".exe")
  renameSync(client, running)
  try {
    renameSync(next, client)
  } catch (failure) {
    renameSync(running, client)
    throw failure
  }
}
