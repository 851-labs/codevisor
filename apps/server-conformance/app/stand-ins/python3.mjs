import { watch } from "node:fs"

const watcher = watch(process.env.STAND_IN_CLIPBOARD, () => process.stdout.write("changed\n"))
process.stdout.write("ready\n")
process.stdin.on("end", () => watcher.close()).resume()
