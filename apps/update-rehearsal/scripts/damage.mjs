import { closeSync, openSync, rmSync, statSync, truncateSync, writeSync } from "node:fs"

const PAGE = 4096
const { DAMAGED_DATABASE: database, DAMAGE: kind } = process.env
const middle = Math.floor(statSync(database).size / PAGE / 2) * PAGE

for (const end of ["-wal", "-shm"]) rmSync(`${database}${end}`, { force: true })
if (kind === "cut off") truncateSync(database, middle)
else overwrite(kind === "in the middle" ? middle : 0)

function overwrite(at) {
  const file = openSync(database, "r+")
  writeSync(file, Buffer.alloc(PAGE, "x"), 0, PAGE, at)
  closeSync(file)
}
