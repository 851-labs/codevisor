import { chmodSync, writeFileSync } from "node:fs"
import { join } from "node:path"

const COMMANDS = {
  codevisor: { entry: "cli.js", words: ["cli"] },
  "codevisor-terminal-proxy": { entry: "terminal-proxy.js", words: ["terminal-proxy"] }
}

export function writeLaunchers(root) {
  writeEntry(join(root, "main.js"), "codevisor-server", [])
  for (const [name, { entry, words }] of Object.entries(COMMANDS)) {
    writeEntry(join(root, entry), name, words)
    writeCommand(join(root, "bin", name), name, words)
  }
  writeFileSync(join(root, "package.json"), `${JSON.stringify({ type: "module" })}\n`)
}

function writeEntry(file, name, words) {
  const given = [name, ...words].map((word) => JSON.stringify(word)).join(", ")
  writeFileSync(
    file,
    `import { join } from "node:path"

const program = join(import.meta.dirname, "bin/codevisor-server")
process.execve(program, [${given}, ...process.argv.slice(2)], process.env)
`
  )
}

function writeCommand(file, name, words) {
  writeFileSync(
    file,
    `#!/usr/bin/env bash
set -euo pipefail
source="\${BASH_SOURCE[0]}"
while [ -L "$source" ]; do
  dir="$(cd -P "$(dirname "$source")" && pwd)"
  source="$(readlink "$source")"
  [[ $source != /* ]] && source="$dir/$source"
done
root="$(cd -P "$(dirname "$source")/.." && pwd)"
exec -a ${name} "$root/bin/codevisor-server" ${words.join(" ")} "$@"
`
  )
  chmodSync(file, 0o755)
}
