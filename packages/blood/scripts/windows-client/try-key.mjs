import { execFileSync } from "node:child_process"
import { generateKeyPairSync } from "node:crypto"
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"

const HOST = "updates.codevisor.dev"
const [folder, openssl = "openssl"] = process.argv.slice(2)
if (folder === undefined) throw new Error("Expected the folder for the keys")
mkdirSync(folder, { recursive: true })
const pair = generateKeyPairSync("ed25519")
writeFileSync(join(folder, "feed-key.json"), JSON.stringify({ privateKey: raw(pair.privateKey, "pkcs8"), publicKey: raw(pair.publicKey, "spki") }))
const config = join(folder, "feed-host.cnf")
writeFileSync(config, `[req]\ndistinguished_name=name\nx509_extensions=host\nprompt=no\n[name]\nCN=${HOST}\n[host]\nsubjectAltName=DNS:${HOST}\nbasicConstraints=critical,CA:true\n`)
const files = ["-config", config, "-keyout", join(folder, "feed-host.pem"), "-out", join(folder, "feed-certificate.pem")]
execFileSync(openssl, ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", ...files], { stdio: "inherit" })

function raw(key, type) {
  return key.export({ format: "der", type }).subarray(-32).toString("base64")
}
