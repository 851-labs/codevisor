import { gunzipSync } from "node:zlib"

import { parseFrontmatter } from "@codevisor/skills"

import type { SkillEntry } from "./mcp-gateway-skills.js"

const BLOCK = 512
const SKILL_FILE = "SKILL.md"

const text = (bytes: Uint8Array, start: number, length: number): string =>
  Buffer.from(bytes.subarray(start, start + length))
    .toString("utf8")
    .replace(/\0[^]*$/, "")

const octal = (bytes: Uint8Array, start: number, length: number): number =>
  Number.parseInt(text(bytes, start, length).trim() || "0", 8)

const paxPath = (record: string): string | undefined =>
  /(?:^|\n)\d+ path=([^\n]*)\n/.exec(record)?.[1]

const relativePath = (name: string): string => name.replace(/^(\.\/)+/, "")

export const skillArchiveFiles = (archive: Uint8Array): ReadonlyMap<string, string> => {
  const tar = gunzipSync(archive)
  const files = new Map<string, string>()
  let longName: string | undefined
  let offset = 0
  while (offset + BLOCK <= tar.length) {
    const header = tar.subarray(offset, offset + BLOCK)
    if (header.every((byte) => byte === 0)) break
    const size = octal(header, 124, 12)
    const type = String.fromCharCode(header[156] ?? 0)
    const body = tar.subarray(offset + BLOCK, offset + BLOCK + size)
    const prefix = text(header, 345, 155)
    const name =
      longName ?? (prefix === "" ? text(header, 0, 100) : `${prefix}/${text(header, 0, 100)}`)
    longName = undefined
    if (type === "L") longName = text(body, 0, size)
    else if (type === "x") longName = paxPath(Buffer.from(body).toString("utf8"))
    else if (type === "0" || type === "\0")
      files.set(relativePath(name), Buffer.from(body).toString("utf8"))
    offset += BLOCK + Math.ceil(size / BLOCK) * BLOCK
  }
  return files
}

const frontmatterOf = (raw: string): { readonly description?: string; readonly body: string } => {
  try {
    const { data, content } = parseFrontmatter(raw)
    const description = data["description"]
    return {
      body: content.trim(),
      ...(typeof description === "string" && description.trim() !== "" ? { description } : {})
    }
  } catch {
    return { body: raw.trim() }
  }
}

export const archivedSkillEntry = (name: string, archive: Uint8Array): SkillEntry | undefined => {
  const files = skillArchiveFiles(archive)
  const document = files.get(SKILL_FILE)
  if (document === undefined) return undefined
  const { description, body } = frontmatterOf(document)
  const supporting = [...files.keys()].filter((path) => path !== SKILL_FILE).toSorted()
  return {
    name,
    builtin: false,
    summary: description ?? name,
    ...(description === undefined ? {} : { composer: description }),
    read: async () =>
      supporting.length === 0
        ? body
        : [
            body,
            `Supporting files (read one with this tool's \`file\` argument): ${supporting.join(", ")}`
          ].join("\n\n"),
    readFile: async (path) => files.get(path)
  }
}
