import { homedir } from "node:os"
import { extname, posix, win32 } from "node:path"
import { fileURLToPath } from "node:url"

import type { MarkdownFileReference } from "@codevisor/chat-core"

export const localArtifactPath = (
  target: string,
  cwd: string | undefined,
  platform: NodeJS.Platform = process.platform
): string | undefined => {
  if (target.startsWith("#") || target.startsWith("//")) return undefined
  const windows = platform === "win32"
  const path = windows ? win32 : posix
  try {
    if (target.startsWith("file://")) {
      const file = new URL(target)
      if (file.hostname !== "") return undefined
      return fileURLToPath(file, { windows })
    }
    const decoded = decodeURIComponent(target)
    if (windows) {
      if (/^[\\/]{2}/.test(decoded)) return undefined
      if (/^[a-z]:[\\/]/i.test(decoded)) return path.normalize(decoded)
    }
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(decoded)) return undefined
    if (decoded.startsWith("~/") || decoded.startsWith("~" + path.sep))
      return path.resolve(homedir(), decoded.slice(2))
    if (path.isAbsolute(decoded)) return decoded
    return cwd === undefined ? undefined : path.resolve(cwd, decoded)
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
