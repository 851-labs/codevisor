import { join } from "node:path"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("../..", import.meta.url))
const created = "2026-01-05T09:00:00.000Z"
const folders = ["src", "generated"]
const rootFiles = ["Northern.mp4", "README.md", "logo.png", "package.json"]
const sourceFiles = ["picker.ts", "search.ts"]

const uploads = {
  icon: {
    path: "apps/www/public/codevisor-icon.png",
    ref: { fileId: "icon", name: "Icon.png", mimeType: "image/png", sizeBytes: 4096, kind: "image" }
  },
  film: {
    path: "apps/client/samples/art/Northern.mp4",
    ref: {
      fileId: "film",
      name: "Northern.mp4",
      mimeType: "video/mp4",
      sizeBytes: 311_688,
      kind: "file"
    },
    durationSeconds: 16
  }
}

const entry = (directory, name) => ({
  name,
  path: `${directory}/${name}`,
  isDirectory: folders.includes(name),
  isSymbolicLink: false
})

const namesIn = (directory) =>
  directory.endsWith("/src") ? sourceFiles : [...folders, ...rootFiles]

export const fileEntries = (path) => ({
  path,
  entries: namesIn(path).map((name) => entry(path, name))
})

export const workspaceMedia = (chat) => ({
  media: Object.values(uploads).map(({ ref, durationSeconds }) => ({
    attachment: ref,
    sessionId: chat.id,
    itemId: ref.fileId,
    createdAt: created,
    source: durationSeconds === undefined ? "message" : "tool",
    durationSeconds
  }))
})

export const workspaceLinks = (chat) => ({
  links: [
    {
      url: "https://example.org/colors",
      title: "Color guide",
      sessionId: chat.id,
      itemId: "guide",
      createdAt: created
    }
  ]
})

let filmFrame
export const uploadedFile = (id, preview = false) => {
  if (id === "film" && preview) {
    if (!filmFrame) {
      const { stdout, success } = Bun.spawnSync([
        "ffmpeg",
        "-loglevel",
        "error",
        "-threads",
        "1",
        "-ss",
        "0.1",
        "-i",
        join(root, uploads.film.path),
        "-frames:v",
        "1",
        "-vf",
        "scale=480:-2",
        "-f",
        "image2pipe",
        "-vcodec",
        "png",
        "pipe:1"
      ])
      if (!success || !stdout.length) throw new Error("No preview frame for Northern.mp4")
      filmFrame = new Blob([stdout], { type: "image/png" })
    }
    return filmFrame
  }
  const upload = uploads[id]
  return upload && Bun.file(join(root, upload.path), { type: upload.ref.mimeType })
}
