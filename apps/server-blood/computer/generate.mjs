import { readFileSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const PIECE_LENGTH = 32_000
const HELPER = "packages/automation/resources/computer-use-linux.py"

const folder = fileURLToPath(new URL(".", import.meta.url))
const text = readFileSync(join(resolve(folder, "../../.."), HELPER), "utf8")
const pieces = text.match(new RegExp(`[^]{1,${PIECE_LENGTH}}`, "gu"))
const constant = (piece, at) => `priv const PIECE_${at}: str = r######"${piece}"######`

writeFileSync(
  join(folder, "linux_helper.blood"),
  `namespace server.computer

fn helper_source() -> str {
    let text = std.bytes.Bytes.new()
${pieces.map((_, at) => `    text.push_str(PIECE_${at})`).join("\n")}
    text.into_str_lossy()
}

${pieces.map(constant).join("\n")}
`
)
