import { Buffer } from "node:buffer"

import { IOS_INSTALL_PATH, IOS_PART_BYTES } from "@codevisor/api"
import { ChannelCipher } from "@codevisor/cloud-crypto"
import { iosRelease as release } from "@codevisor/cloud-db/schema"
import { and, eq, gt, isNotNull } from "drizzle-orm"
import type { Context } from "hono"

import type { MachineEnv } from "./machine-auth.js"
import type { ArchiveObjects } from "./sandboxes/archive-parts.js"

type Release = typeof release.$inferSelect
const types = new Set(["install", "manifest.plist", "app.ipa"])

export const downloadBuild = async (c: Context<MachineEnv>) => {
  const token = c.req.param("token") ?? ""
  const file = c.req.param("file") ?? ""
  if (!/^[a-f0-9]{64}$/.test(token) || !types.has(file)) return c.notFound()
  const key = Buffer.from(token, "hex")
  const hash = await crypto.subtle.digest("SHA-256", key)
  const [row] = await c.env.DB.select()
    .from(release)
    .where(
      and(
        eq(release.digest, Buffer.from(hash).toString("hex")),
        isNotNull(release.userId),
        gt(release.expiresAt, Date.now())
      )
    )
  if (!row || row.received !== Math.ceil(row.size / IOS_PART_BYTES)) return c.notFound()
  const origin = new URL(c.env.PUBLIC_BASE_URL)
  if (origin.protocol !== "https:") return c.body(null, 503)
  const base = origin.origin + IOS_INSTALL_PATH + "/" + token
  if (file === "install") {
    c.header(
      "Content-Security-Policy",
      "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'"
    )
    return c.html(installPage(row, base))
  }
  if (file === "manifest.plist")
    return c.body(manifest(row, base), 200, { "Content-Type": "text/xml; charset=utf-8" })
  return streamPackage(c, row, new ChannelCipher(key), c.env.sandboxRuntime!.archiveObjects!)
}

const xml = (s: string) =>
  s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")

const installPage = (app: Release, base: string) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Install ${xml(app.title)}</title><style>
body{font:17px system-ui;color-scheme:light dark;background:Canvas;color:CanvasText;margin:10vh auto;max-width:26rem;padding:1.5rem;overflow-wrap:anywhere}
h1{margin-bottom:0}p{color:GrayText;line-height:1.5}a{display:block;text-align:center;background:#145cdf;color:white;font-weight:600;padding:1rem;border-radius:1rem;text-decoration:none;margin:2rem 0}
</style></head><body><strong>Codevisor · Private build</strong>
<h1>${xml(app.title)}</h1><p>${app.bundleId} · Build ${app.version}</p>
<a href="itms-services://?action=download-manifest&amp;url=${encodeURIComponent(base + "/manifest.plist")}">Install on iPhone</a>
<p>Only install builds you requested and trust. Confirm the installation in iOS, then open the app from your Home Screen.</p></body></html>`

const manifest = (app: Release, base: string) => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>items</key><array><dict>
<key>assets</key><array><dict><key>kind</key><string>software-package</string>
<key>url</key><string>${xml(base)}/app.ipa</string></dict></array>
<key>metadata</key><dict>
<key>bundle-identifier</key><string>${app.bundleId}</string>
<key>bundle-version</key><string>${app.version}</string>
<key>kind</key><string>software</string>
<key>title</key><string>${xml(app.title)}</string>
</dict></dict></array></dict></plist>`

interface Span {
  start: number
  end: number
}

const byteRange = (range: string, size: number): Span | undefined => {
  const pair = /^bytes=(\d*)-(\d*)$/.exec(range)
  if (!pair || (!pair[1] && !pair[2])) return undefined
  const start = pair[1] ? Number(pair[1]) : Math.max(0, size - Number(pair[2]))
  const end = pair[1] && pair[2] ? Math.min(size - 1, Number(pair[2])) : size - 1
  if (start <= end) return { start, end }
  return undefined
}

const streamPackage = (
  c: Context<MachineEnv>,
  row: Release,
  cipher: ChannelCipher,
  objects: ArchiveObjects
) => {
  const range = c.req.header("Range")
  const span = range ? byteRange(range, row.size) : { start: 0, end: row.size - 1 }
  if (!span) return c.body(null, 416, { "Content-Range": "bytes */" + row.size })
  let index = Math.floor(span.start / IOS_PART_BYTES)
  const body = new ReadableStream({
    async pull(controller) {
      const offset = index * IOS_PART_BYTES
      const sealed = await objects.get(row.parts[index]!)
      const bytes = cipher.open(row.id, "opener-to-responder", index, sealed)
      controller.enqueue(bytes.subarray(Math.max(0, span.start - offset), span.end - offset + 1))
      index += 1
      if (index * IOS_PART_BYTES > span.end) controller.close()
    }
  })
  if (range) c.header("Content-Range", `bytes ${span.start}-${span.end}/${row.size}`)
  return c.body(body, range ? 206 : 200, {
    "Accept-Ranges": "bytes",
    "Content-Type": "application/octet-stream",
    "Content-Disposition": "attachment; filename=app.ipa",
    "Content-Length": String(span.end - span.start + 1)
  })
}
