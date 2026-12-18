import { recordOrEmpty } from "./unknown-values.js"

interface PreviewWindow {
  readonly id: number
  readonly pid: number
  readonly started: string
  readonly name: string
  readonly width: number
  readonly height: number
}

interface ActivePreview {
  readonly window: PreviewWindow
  readonly controller: AbortController
  readonly expiry: NodeJS.Timeout
}

const chatId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const idleTimeout = 30_000

export class WindowsPreviews {
  private readonly sessions = new Map<string, ActivePreview>()
  private readonly pending = new Map<string, symbol>()

  current(sessionId: string): { window: PreviewWindow; signal: AbortSignal } | undefined {
    const active = this.sessions.get(sessionId.toLowerCase())
    if (active === undefined) return undefined
    return { window: active.window, signal: active.controller.signal }
  }

  observe(sessionId: string): ((value: unknown) => void) | undefined {
    if (!chatId.test(sessionId)) return undefined
    const key = sessionId.toLowerCase()
    const request = Symbol()
    this.pending.set(key, request)
    return (value) => {
      if (this.pending.get(key) !== request) return
      this.pending.delete(key)
      const window = previewWindow(value)
      if (window === undefined) return this.end(key)
      const controller = this.controllerFor(key, window)
      const expiry = setTimeout(() => this.end(key), idleTimeout)
      expiry.unref()
      this.sessions.set(key, { window, controller, expiry })
    }
  }

  end(sessionId: string): void {
    const key = sessionId.toLowerCase()
    this.pending.delete(key)
    const active = this.sessions.get(key)
    if (active === undefined) return
    this.sessions.delete(key)
    clearTimeout(active.expiry)
    active.controller.abort()
  }

  clear(): void {
    this.pending.clear()
    for (const key of this.sessions.keys()) this.end(key)
  }

  private controllerFor(key: string, next: PreviewWindow): AbortController {
    const active = this.sessions.get(key)
    if (active !== undefined && sameWindow(active.window, next)) {
      clearTimeout(active.expiry)
      return active.controller
    }
    this.end(key)
    return new AbortController()
  }
}

const sameWindow = (a: PreviewWindow, b: PreviewWindow): boolean =>
  a.id === b.id && a.pid === b.pid && a.started === b.started

const positiveInteger = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0

const previewWindow = (value: unknown): PreviewWindow | undefined => {
  const { id, pid, started, name, width, height } = recordOrEmpty(value)
  if (!positiveInteger(id) || !positiveInteger(pid) || typeof name !== "string") return undefined
  if (typeof started !== "string" || !/^\d{1,19}$/.test(started)) return undefined
  if (!positiveInteger(width) || !positiveInteger(height)) return undefined
  return { id, pid, started, name, width, height }
}
