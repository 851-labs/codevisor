import { hash } from "node:crypto"
import { readFile } from "node:fs/promises"

export async function readJson(path, digest) {
  const bytes = await readFile(path)
  if (digest && hash("sha256", bytes) !== digest) throw new Error(`SHA256 mismatch for ${path}.`)
  const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes)
  const value = JSON.parse(text)
  rejectDuplicateKeys(text)
  return value
}

function rejectDuplicateKeys(text) {
  const objects = []
  for (const [token, key] of text.matchAll(/[{}]|("(?:[^"\\]|\\.)*")\s*:?/gu)) {
    if (token === "{") objects.push(new Set())
    if (token === "}") objects.pop()
    if (!token.endsWith(":")) continue

    const name = JSON.parse(key)
    const keys = objects.at(-1)
    if (keys.has(name)) throw new Error(`Duplicate JSON key ${name}.`)
    keys.add(name)
  }
}
