import { createHash } from "node:crypto"
import { readdirSync, readFileSync, writeFileSync } from "node:fs"
import { join, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const PIECE_LENGTH = 32_000
const HASH_LENGTH = 8
const PER_INSTALL_FILE = "relay-config.js"
const HASHED = /\.(js|json|html|css)$/

const folder = fileURLToPath(new URL(".", import.meta.url))
const source = join(resolve(folder, "../../.."), "packages/automation/resources/browser-extension")

const filesIn = (directory) =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) return filesIn(path)
    return entry.name === ".DS_Store" ? [] : [relative(source, path)]
  })

const contentHash = () => {
  const hash = createHash("sha256")
  const names = readdirSync(source).filter((name) => HASHED.test(name) && name !== PER_INSTALL_FILE)
  for (const name of names.toSorted()) hash.update(name).update(readFileSync(join(source, name)))
  return hash.digest("hex").slice(0, HASH_LENGTH)
}

const piecesOf = (path) => {
  const encoded = readFileSync(join(source, path)).toString("base64")
  return encoded.match(new RegExp(`.{1,${PIECE_LENGTH}}`, "g")) ?? [""]
}

const manifest = JSON.parse(readFileSync(join(source, "manifest.json"), "utf8"))
const declared = /CODEVISOR_EXTENSION_PROTOCOL = (\d+)/.exec(
  readFileSync(join(source, "extension-build.js"), "utf8")
)
if (declared === null) throw new Error("The extension doesn't declare its protocol")

const packed = (path) =>
  `        Packed { path: "${path}", pieces: [${piecesOf(path)
    .map((piece) => `"${piece}"`)
    .join(", ")}] },`

writeFileSync(
  join(folder, "extension_files.blood"),
  `namespace server.chrome

struct Packed { path: str, pieces: Vec<str> }

const EXTENSION_PROTOCOL: f64 = ${declared[1]}.0
const EXTENSION_BUILD: str = "${manifest.version} (${contentHash()})"

fn packed_files() -> Vec<Packed> {
    [
${filesIn(source).toSorted().map(packed).join("\n")}
    ]
}
`
)
