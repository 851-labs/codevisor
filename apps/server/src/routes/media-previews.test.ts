import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import sharp from "sharp"
import { expect, it, onTestFinished } from "vitest"

import { start } from "../test-support.js"
import { idOf } from "./response-test-support.js"

it("serves bounded file and filesystem previews without changing original download bytes", async () => {
  const { server } = await start()
  const root = await mkdtemp(join(tmpdir(), "codevisor-preview-route-"))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const bytes = await sharp({
    create: { width: 1200, height: 800, channels: 3, background: "blue" }
  })
    .png()
    .toBuffer()
  const path = join(root, "image.png")
  await writeFile(path, bytes)
  const uploaded = await fetch(`${server.url}/v1/files?name=image.png`, {
    method: "POST",
    headers: { "Content-Type": "image/png" },
    body: new Uint8Array(bytes)
  })
  const fileId = idOf(await uploaded.json())
  for (const route of [`/v1/files/${fileId}`, `/v1/fs/file?path=${encodeURIComponent(path)}`]) {
    const preview = await fetch(`${server.url}${route}${route.includes("?") ? "&" : "?"}preview=1`)
    expect(preview.status).toBe(200)
    expect(preview.headers.get("content-type")).toBe("image/png")
    expect((await sharp(Buffer.from(await preview.arrayBuffer())).metadata()).width).toBe(480)
    expect(Buffer.from(await (await fetch(`${server.url}${route}`)).arrayBuffer())).toEqual(bytes)
  }
})

it("answers 422 for a file the server can't make a preview of", async () => {
  const { server } = await start()
  const root = await mkdtemp(join(tmpdir(), "codevisor-preview-route-"))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const path = join(root, "broken.png")
  await writeFile(path, "not an image")

  const preview = await fetch(`${server.url}/v1/fs/file?path=${encodeURIComponent(path)}&preview=1`)

  expect(preview.status).toBe(422)
})

it("keeps a server-side write failure retryable instead of calling the file unpreviewable", async () => {
  const { server, services } = await start()
  const root = await mkdtemp(join(tmpdir(), "codevisor-preview-route-"))
  const previews = join(services.attachments.root, "previews")
  await mkdir(previews, { recursive: true })
  await chmod(previews, 0o500)
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const path = join(root, "image.png")
  await writeFile(
    path,
    await sharp({ create: { width: 8, height: 8, channels: 3, background: "red" } })
      .png()
      .toBuffer()
  )

  const preview = await fetch(`${server.url}/v1/fs/file?path=${encodeURIComponent(path)}&preview=1`)

  expect(preview.status).toBe(500)
})
