import { readFileSync } from "node:fs"

const [what, file] = process.argv.slice(2)
const given = JSON.parse(readFileSync(file, "utf8"))
const asked = await fetch(process.env.STAND_IN_UPDATER, {
  method: "POST",
  body: JSON.stringify({ what, given })
})
const { said, status } = await asked.json()
const out = what === "check" ? process.stdout : process.stderr
out.write(JSON.stringify(said))
process.exitCode = status
