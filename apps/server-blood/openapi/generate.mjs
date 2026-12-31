import { writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const PIECE_LENGTH = 32_000
const VERSION = "0.0.0-codevisor-version"

const folder = fileURLToPath(new URL(".", import.meta.url))
const repo = resolve(folder, "../../..")
const { makeOpenApiDocument } = await import(join(repo, "packages/api/dist/index.js"))

const page = JSON.stringify(makeOpenApiDocument(VERSION))
const pieces = page.match(new RegExp(`[^]{1,${PIECE_LENGTH}}`, "g"))
const constant = (piece, at) => `priv const PIECE_${at}: str = r###"${piece}"###`

const source = `namespace server.openapi

pub fn document(version: str) -> str {
    let page = std.bytes.Bytes.new()
${pieces.map((_, at) => `    page.push_str(PIECE_${at})`).join("\n")}
    std.text.replace(page.into_str_lossy(), "${VERSION}", version)
}

${pieces.map(constant).join("\n")}
`

writeFileSync(join(folder, "document.blood"), source)
