import { closeSync, openSync, rmSync, writeSync } from "node:fs"

const database = process.env.DAMAGED_DATABASE
rmSync(`${database}-wal`, { force: true })
const file = openSync(database, "r+")
writeSync(file, Buffer.alloc(4096, "x"), 0, 4096, 0)
closeSync(file)
