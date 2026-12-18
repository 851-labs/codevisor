import { expect, it, vi } from "vitest"

import { windowsClipboard } from "./windows-clipboard.js"

it("round trips the desktop's text, HTML and images and stops watching on disconnect", async () => {
  const item = [
    { type: "public.utf8-plain-text", data: Buffer.from("Grüße ✔") },
    { type: "public.html", data: Buffer.from("<b>Grüße ✔</b>") },
    { type: "public.png", data: Buffer.from([255, 1, 0]) }
  ]
  const encoded = Object.fromEntries(item.map(({ type, data }) => [type, data.toString("base64")]))
  const changed = vi.fn()
  const close = vi.fn(async () => undefined)
  const request = vi.fn(async () => encoded)
  const connect = vi.fn((notify: () => void) => {
    notify()
    return { request, close }
  })
  const clipboard = windowsClipboard(connect)
  expect(connect).not.toHaveBeenCalled()
  const stop = await clipboard.watch(changed)
  expect(changed).toHaveBeenCalledOnce()
  expect(await clipboard.read()).toEqual([item])
  expect(
    await clipboard.write([[...item, { type: "untrusted.binary", data: Buffer.of(0) }]])
  ).toEqual([item])
  expect(request).toHaveBeenLastCalledWith(
    { type: "write", data: encoded },
    expect.any(AbortSignal)
  )
  stop()
  expect(close).toHaveBeenCalledOnce()
  await expect(clipboard.read()).rejects.toThrow(/closed/)
})

it("does not write unknown clipboard formats and cleans up when the watch fails", async () => {
  const close = vi.fn(async () => undefined)
  const clipboard = windowsClipboard(() => ({
    close,
    request: async () => {
      throw new Error("Desktop locked")
    }
  }))
  await expect(clipboard.watch(() => undefined)).rejects.toThrow("Desktop locked")
  expect(close).toHaveBeenCalledOnce()
  await expect(clipboard.write([[{ type: "unknown", data: Buffer.of(1) }]])).rejects.toThrow(
    /format/
  )
})
