import { homedir } from "node:os"
import { extname, isAbsolute, resolve } from "node:path"
import { fileURLToPath } from "node:url"

import type { MarkdownFileReference } from "@codevisor/chat-core"

export const localArtifactPath = (target: string, cwd: string | undefined): string | undefined => {
  if (target.startsWith("#") || target.startsWith("//")) return undefined
  try {
    if (target.startsWith("file://")) return fileURLToPath(target)
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(target)) return undefined
    const decoded = decodeURIComponent(target)
    if (decoded.startsWith("~/")) return resolve(homedir(), decoded.slice(2))
    if (isAbsolute(decoded)) return decoded
    return cwd === undefined ? undefined : resolve(cwd, decoded)
  } catch {
    return undefined
  }
}

const sourceExtensions = new Set([
  ".c",
  ".cc",
  ".cpp",
  ".h",
  ".hpp",
  ".rs",
  ".go",
  ".py",
  ".rb",
  ".sh",
  ".swift",
  ".js",
  ".jsx",
  ".ts",
  ".tsx",
  ".java",
  ".kt",
  ".css",
  ".scss",
  ".sql",
  ".toml",
  ".yaml",
  ".yml",
  ".md",
  ".json"
])

export const shouldCaptureFile = (reference: MarkdownFileReference): boolean =>
  reference.embedded ||
  (!/(?:#L\d+(?:-L?\d+)?|:\d+(?::\d+)?)$/.test(reference.target) &&
    extname(reference.target) !== "" &&
    !sourceExtensions.has(extname(reference.target).toLowerCase()))
