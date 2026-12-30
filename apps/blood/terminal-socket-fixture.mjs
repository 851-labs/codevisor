export function captureSocket(t, respond) {
  const urls = []
  const frames = []
  const closed = []
  class Socket extends EventTarget {
    readyState = 1
    constructor(url) {
      super()
      this.url = url
      urls.push(url)
      queueMicrotask(() => {
        this.frame({ type: "ready", seq: 0, protocol: 2 })
        this.frame({ type: "size", seq: 0, cols: 80, rows: 24 })
        respond.before?.(this)
      })
    }
    frame(data) {
      this.dispatchEvent(
        new MessageEvent("message", {
          data:
            typeof data === "object" && !(data instanceof ArrayBuffer) ? JSON.stringify(data) : data
        })
      )
    }
    send(data) {
      frames.push(JSON.parse(data))
      respond.sent?.(this)
    }
    close() {
      closed.push(this.url)
      this.readyState = 3
      this.dispatchEvent(new Event("close"))
    }
  }
  t.mock.method(globalThis, "WebSocket", function (url) {
    return new Socket(url)
  })
  return { urls, frames, closed }
}
