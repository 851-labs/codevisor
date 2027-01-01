import { generateKeyPairSync } from "node:crypto"
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

const [folder] = process.argv.slice(2)
const pair = generateKeyPairSync("ed25519")
const about = "/usr/lib/codevisor/app/BUILD.json"
const build = JSON.parse(readFileSync(about, "utf8"))
writeFileSync(about, `${JSON.stringify({ ...build, updateKey: raw(pair.publicKey, "spki") })}\n`)
writeFileSync(join(folder, "feed-key"), raw(pair.privateKey, "pkcs8"), { mode: 0o644 })

function raw(key, type) {
  return key.export({ format: "der", type }).subarray(-32).toString("base64")
}
