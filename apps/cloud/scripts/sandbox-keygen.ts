import { parseMasterKeys } from "../src/sandboxes/secret-box.ts"

const version = Number(process.argv[2] ?? "1")
if (!Number.isInteger(version) || version < 1)
  throw new Error("usage: sandbox:keygen [version, 1 or higher]")
const entry = `${version}:${Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url")}`
parseMasterKeys(entry)
console.log(
  `SANDBOX_SECRETS_KEY entry, version ${version} (secret; set it on the Fly cloud app and keep a copy in the team password manager):`
)
console.log(entry)
