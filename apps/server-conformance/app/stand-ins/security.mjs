import { copyFileSync, readFileSync } from "node:fs"
import { join } from "node:path"

const words = process.argv.slice(2)
const home = process.env.HOME
const signing = () => JSON.parse(readFileSync(join(home, "signing.json"), "utf8"))
const after = (flag) => words[words.indexOf(flag) + 1]

const commands = {
  "find-identity": () => process.stdout.write(signing().identities),
  "find-certificate": () => process.stdout.write(signing().certificates),
  cms: () => copyFileSync(after("-i"), after("-o"))
}
commands[words[0]]()
