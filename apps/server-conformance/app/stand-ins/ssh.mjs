import { readFileSync, writeFileSync } from "node:fs"

const heard = process.env.STAND_IN_HEARD
writeFileSync(heard + ".words", process.argv.slice(2).join(" "))
writeFileSync(heard, readFileSync(0))
writeFileSync(heard + ".ready", "")
console.log("Connected")
