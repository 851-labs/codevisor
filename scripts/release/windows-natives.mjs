import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { gunzipSync } from "node:zlib"

const systemTool = (name) =>
  process.platform === "win32" ? join(process.env.SystemRoot, "System32", name + ".exe") : name

export const installWindowsSqlite = (manifest) => {
  const directory = dirname(manifest)
  const binding = "build/Release/better_sqlite3.node"
  const { version } = JSON.parse(readFileSync(manifest, "utf8"))
  const name = `better-sqlite3-v${version}-node-v${process.versions.modules}-win32-x64.tar.gz`
  const archive = download(
    `https://github.com/WiseLibs/better-sqlite3/releases/download/v${version}/${name}`,
    "013654a02283d9c6de7af62b8cdc51f91c9396a6a1dd3beb063b18c6a456c984"
  )
  execFileSync(systemTool("tar"), ["-xzf", "-", "-C", directory, binding], { input: archive })
}

export const installWindowsFfmpeg = (manifest) => {
  const pkg = JSON.parse(readFileSync(manifest, "utf8"))
  const tag = pkg["ffmpeg-static"]["binary-release-tag"]
  const base = "https://github.com/eugeneware/ffmpeg-static/releases/download/" + tag
  const binary = join(dirname(manifest), "ffmpeg.exe")
  const license = download(
    base + "/win32-x64.LICENSE",
    "8ceb4b9ee5adedde47b31e975c1d90c73ad27b6b165a1dcd80c7c545eb65b903"
  )
  const readme = download(
    base + "/win32-x64.README",
    "a636a7183c58006351acbaf35303c0ed85c6e1320fd4e80de453ba6157de6311"
  )
  const compressed = download(
    base + "/ffmpeg-win32-x64.gz",
    "8883a3dffbd0a16cf4ef95206ea05283f78908dbfb118f73c83f4951dcc06d77"
  )
  writeFileSync(binary + ".LICENSE", license)
  writeFileSync(binary + ".README", readme)
  writeFileSync(binary, gunzipSync(compressed))
}

const download = (url, sha256) => {
  const stage = mkdtempSync(join(tmpdir(), "cv-download-"))
  const file = join(stage, "asset")
  try {
    console.log("Downloading " + url)
    execFileSync(
      systemTool("curl"),
      [
        "-q",
        "--fail",
        "--location",
        "--silent",
        "--show-error",
        "--retry",
        "4",
        "--retry-all-errors",
        "--connect-timeout",
        "15",
        "--max-time",
        "180",
        "--output",
        file,
        url
      ],
      { stdio: "inherit" }
    )
    const bytes = readFileSync(file)
    if (createHash("sha256").update(bytes).digest("hex") !== sha256)
      throw new Error("Checksum mismatch for " + url)
    return bytes
  } finally {
    rmSync(stage, { recursive: true, force: true })
  }
}
