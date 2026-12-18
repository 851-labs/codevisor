import { connectWindowsClipboard } from "@codevisor/automation"

import type { DesktopClipboard } from "../routes/vnc-clipboard-bridge.js"
import { type ClipboardContent, isRecord, TEXT_TYPE } from "../routes/vnc-clipboard.js"

const formats = new Set([TEXT_TYPE, "public.html", "public.rtf", "public.png", "public.jpeg"])

export const windowsClipboard = (
  connect: typeof connectWindowsClipboard = connectWindowsClipboard
): DesktopClipboard => {
  let helper: ReturnType<typeof connect> | undefined
  const request = async (message: Record<string, unknown>) => {
    if (!helper) throw new Error("The clipboard connection is closed.")
    return helper.request(message, AbortSignal.timeout(8000))
  }
  const close = () => {
    void helper?.close()
    helper = undefined
  }
  return {
    watch: async (changed) => {
      helper = connect(changed)
      try {
        await request({ type: "watch" })
        return close
      } catch (error) {
        close()
        throw error
      }
    },
    read: async () => decode(await request({ type: "read" })),
    write: async (content) => {
      const data: Record<string, string> = {}
      for (const item of content) {
        for (const representation of item) {
          if (formats.has(representation.type))
            data[representation.type] ??= representation.data.toString("base64")
        }
        if (Object.keys(data).length > 0) break
      }
      if (Object.keys(data).length === 0) throw new Error("No supported Windows clipboard format.")
      return decode(await request({ type: "write", data }))
    }
  }
}

const decode = (response: unknown): ClipboardContent => {
  const item = Object.entries(isRecord(response) ? response : {}).flatMap(([type, data]) =>
    formats.has(type) && typeof data === "string"
      ? [{ type, data: Buffer.from(data, "base64") }]
      : []
  )
  if (item.length === 0) throw new Error("The Windows clipboard is empty or unsupported.")
  return [item]
}
