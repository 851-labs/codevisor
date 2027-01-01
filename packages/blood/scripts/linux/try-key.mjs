import { execFileSync } from "node:child_process"
import { generateKeyPairSync } from "node:crypto"
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

const [folder] = process.argv.slice(2)
const pair = generateKeyPairSync("ed25519")
const about = "/usr/lib/codevisor/app/BUILD.json"
const build = JSON.parse(readFileSync(about, "utf8"))
writeFileSync(about, `${JSON.stringify({ ...build, updateKey: raw(pair.publicKey, "spki") })}\n`)
writeFileSync(join(folder, "feed-key"), raw(pair.privateKey, "pkcs8"), { mode: 0o644 })

const host = "updates.codevisor.dev"
const words = `req -x509 -newkey rsa:2048 -nodes -days 2 -subj /CN=${host} -addext subjectAltName=DNS:${host}`
const files = ["-keyout", join(folder, "feed-host.pem"), "-out", join(folder, "feed-certificate.pem")]
execFileSync("openssl", [...words.split(" "), ...files], { stdio: "ignore" })

function raw(key, type) {
  return key.export({ format: "der", type }).subarray(-32).toString("base64")
}
