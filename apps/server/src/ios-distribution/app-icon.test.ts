import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { expect, it, onTestFinished } from "vitest"

import { appIconPNG } from "./app-icon.js"

it.runIf(process.platform === "darwin")(
  "uses the exported primary icon at iPhone scale and ignores assets outside the app",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "ios-icon-"))
    onTestFinished(() => rm(root, { recursive: true, force: true }))
    const app = join(root, "Demo.app")
    await mkdir(app)
    const png = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      "base64"
    )
    const external = join(root, "Other.png")
    await writeFile(external, png)
    await symlink(external, join(app, "Primary60x60@3x.png"))
    await writeFile(join(app, "Primary76x76@2x~ipad.png"), png)
    const info = {
      CFBundleIcons: { CFBundlePrimaryIcon: { CFBundleIconFiles: ["Primary60x60"] } },
      CFBundleIconFile: "../Other.png"
    }
    const thumbnail = () => appIconPNG(app, info, join(root, "thumbnail.png"))
    expect(await thumbnail()).toBeUndefined()
    const source = join(app, "Primary60x60@2x.png")
    await writeFile(source, "invalid image")
    expect(await thumbnail()).toBeUndefined()
    await writeFile(source, png)
    expect(await thumbnail()).toMatch(/^iVBORw0KGgo/)
  }
)
