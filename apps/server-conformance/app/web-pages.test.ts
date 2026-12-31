import { readdirSync, readFileSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { dirname, join } from "node:path"

import { jsonRequest, makeServices, startWithApp } from "@codevisor/server/src/test-support.js"
import sharp from "sharp"
import { describe, expect, it, onTestFinished, vi } from "vitest"

import { portOf } from "./reading.js"

interface File {
  readonly body: Buffer | string
  readonly type?: string
  readonly status?: number
  readonly headers?: Readonly<Record<string, string>>
}

const picture = (width: number, height: number, alpha = 1) =>
  sharp({ create: { width, height, channels: 4, background: { r: 200, g: 40, b: 90, alpha } } })
    .png()
    .toBuffer()

const openSite = async (files: Record<string, File>) => {
  const asked: Array<string> = []
  const site = createServer((request, response) => {
    asked.push(request.url!)
    const file = files[request.url!]
    if (file === undefined) {
      response.writeHead(404).end()
      return
    }
    response.writeHead(file.status ?? 200, {
      "Content-Type": file.type ?? "text/html",
      ...file.headers
    })
    response.end(file.body)
  })
  await new Promise<void>((resolve) => site.listen(0, "127.0.0.1", resolve))
  onTestFinished(() => {
    site.closeAllConnections()
    site.close()
  })
  return { asked, origin: `http://127.0.0.1:${portOf(site)}` }
}

const openServer = async () => {
  const { services } = await makeServices("server-a")
  const unused = {
    preview: () => Promise.reject(new Error("unused")),
    image: () => Promise.reject(new Error("unused"))
  }
  const server = await startWithApp({ ...services, linkPreviews: unused })
  return { data: dirname(services.attachments.root), server }
}

const encoded = encodeURIComponent

describe("link previews", () => {
  it("reads a page and its picture, keeps both, and refreshes old ones in the background", async () => {
    const site = await openSite({
      "/page": {
        body: `<html><head><meta property="og:title" content="Tom &amp;amp; Jerry"><meta content='A story' name=description>
          <meta property="og:site_name" content="Films"><meta property="og:image" content="/cover.png"></head><body>`
      },
      "/cover.png": { body: await picture(1600, 400), type: "image/png" }
    })
    const { data, server } = await openServer()
    const url = `${site.origin}/page#part`

    const preview = await jsonRequest(server, `/v1/link-previews?url=${encoded(url)}`)
    expect(preview).toEqual({
      status: 200,
      body: {
        url: `${site.origin}/page`,
        title: "Tom & Jerry",
        description: "A story",
        siteName: "Films",
        image: { width: 800, height: 200, color: "#c82858" }
      }
    })
    const image = await fetch(`${server.url}/v1/link-previews/image?url=${encoded(url)}`)
    expect(image.headers.get("content-type")).toBe("image/jpeg")
    expect(image.headers.get("cache-control")).toBe("private, max-age=86400")
    expect(await sharp(Buffer.from(await image.arrayBuffer())).metadata()).toMatchObject({
      width: 800,
      height: 200
    })
    expect(site.asked).toEqual(["/page", "/cover.png"])

    const record = readdirSync(join(data, "link-previews")).find((name) => name.endsWith(".json"))!
    const path = join(data, "link-previews", record)
    writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, "utf8")), fetchedAt: 1 }))
    expect((await jsonRequest(server, `/v1/link-previews?url=${encoded(url)}`)).status).toBe(200)
    await vi.waitFor(() => expect(site.asked).toHaveLength(4), { timeout: 3_000 })
  })

  it("titles a direct picture, follows refresh pages, and says when there is nothing", async () => {
    const site = await openSite({
      "/my%20photo.png": { body: await picture(20, 10, 0.5), type: "image/png" },
      "/moved": { body: "", status: 302, headers: { Location: "/hop" } },
      "/hop": { body: `<head><meta http-equiv="refresh" content="0; url='/end'"></head>` },
      "/end": { body: "<title> The \n end </title>" },
      "/blank": { body: "<p>nothing</p>" }
    })
    const { server } = await openServer()
    const previewOf = (path: string) =>
      jsonRequest(server, `/v1/link-previews?url=${encoded(site.origin + path)}`)

    expect((await previewOf("/my%20photo.png")).body).toMatchObject({
      title: "my photo.png",
      image: { width: 20, height: 10 }
    })
    const image = await fetch(
      `${server.url}/v1/link-previews/image?url=${encoded(`${site.origin}/my%20photo.png`)}`
    )
    expect(image.headers.get("content-type")).toBe("image/png")
    expect((await previewOf("/moved")).body).toEqual({
      url: `${site.origin}/end`,
      title: "The end"
    })
    expect(await previewOf("/blank")).toMatchObject({ status: 404, body: { error: "No preview" } })
    expect(await previewOf("/blank")).toMatchObject({ status: 404 })
    expect(site.asked.filter((path) => path === "/blank")).toHaveLength(1)
    expect(await jsonRequest(server, "/v1/link-previews?url=file:///etc/hosts")).toMatchObject({
      status: 404
    })
    expect(await jsonRequest(server, "/v1/link-previews")).toMatchObject({ status: 400 })
  })
})

describe("site icons", () => {
  it("picks the best declared icon for the appearance and falls back to favicon.ico", async () => {
    const ico = Buffer.from([0, 0, 1, 0, 1, 0])
    const site = await openSite({
      "/": {
        body: `<head><link rel="icon" href="/broken.png" sizes="64x64" media="(prefers-color-scheme: dark)">
          <link rel="icon" href="/dark.svg" type="image/svg+xml" media="(prefers-color-scheme: dark)">
          <link rel="shortcut icon" href="/light.png" sizes="300x300"></head>`
      },
      "/dark.svg": {
        body: `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16" fill="#0a0"/></svg>`,
        type: "image/svg+xml"
      },
      "/light.png": { body: await picture(300, 300), type: "image/png" },
      "/favicon.ico": { body: ico, type: "image/x-icon" }
    })
    const { server } = await openServer()
    const iconFor = async (origin: string, theme: string) => {
      const answer = await fetch(
        `${server.url}/v1/tool-icons/site?origin=${encoded(origin)}&theme=${theme}`
      )
      return {
        type: answer.headers.get("content-type"),
        bytes: Buffer.from(await answer.arrayBuffer())
      }
    }

    const dark = await iconFor(site.origin, "dark")
    expect(dark.type).toBe("image/png")
    expect(await sharp(dark.bytes).metadata()).toMatchObject({ width: 128, height: 128 })
    expect(await sharp((await iconFor(site.origin, "light")).bytes).metadata()).toMatchObject({
      width: 128,
      height: 128
    })
    expect(
      (await sharp((await iconFor(site.origin, "light")).bytes).stats()).dominant
    ).toMatchObject({ r: 200, g: 40, b: 88 })

    const plain = await openSite({ "/favicon.ico": { body: ico, type: "image/x-icon" } })
    expect(await iconFor(plain.origin, "light")).toEqual({ type: "image/x-icon", bytes: ico })
    const none = await openSite({})
    const missing = `/v1/tool-icons/site?origin=${encoded(none.origin)}`
    expect(await jsonRequest(server, missing)).toMatchObject({
      status: 404,
      body: { error: "No icon" }
    })
    expect(await jsonRequest(server, missing)).toMatchObject({ status: 404 })
    expect(none.asked).toEqual(["/", "/favicon.ico"])
    expect(await jsonRequest(server, "/v1/tool-icons/site")).toMatchObject({ status: 400 })
  })

  it.runIf(process.platform === "darwin")("shows an installed app's icon", async () => {
    const { server } = await openServer()
    const answer = await fetch(
      `${server.url}/v1/tool-icons/app?bundleId=com.apple.calculator&path=/System/Applications/Calculator.app`
    )
    expect(answer.headers.get("content-type")).toBe("image/png")
    expect(await sharp(Buffer.from(await answer.arrayBuffer())).metadata()).toMatchObject({
      width: 128,
      height: 128
    })
    expect((await fetch(`${server.url}/v1/tool-icons/app?bundleId=not-an-app`)).status).toBe(404)
  })
})
