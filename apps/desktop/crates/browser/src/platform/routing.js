;(() => {
  const page = document
  const route = (input) => {
    try {
      const url = new URL(input, page.baseURI)
      if (
        url.username ||
        url.password ||
        !["http:", "https:", "ws:", "wss:"].includes(url.protocol)
      )
        return input
      const host = url.hostname
      if (host === "localhost" || host === "localhost." || host === "0.0.0.0")
        url.hostname = "proxy.localhost"
      else if (host === "[::1]") url.hostname = "ipv6.proxy.localhost"
      else if (/^127(\.\d+){3}$/.test(host))
        url.hostname = "ipv4-" + host.replaceAll(".", "-") + ".proxy.localhost"
      else return input
      return url.href
    } catch {
      return input
    }
  }
  for (const key of ["WebSocket", "EventSource"]) {
    if (!globalThis[key]) continue
    globalThis[key] = new Proxy(globalThis[key], {
      construct(target, args, constructor) {
        if (args.length) args[0] = route(args[0])
        return Reflect.construct(target, args, constructor)
      }
    })
  }
  const open = Reflect.get(XMLHttpRequest.prototype, "open")
  XMLHttpRequest.prototype.open = function (...args) {
    if (args.length > 1) args[1] = route(args[1])
    return Reflect.apply(open, this, args)
  }
  const fetch = globalThis.fetch
  globalThis.fetch = function (input, ...rest) {
    if (typeof input === "string" || input instanceof URL) input = route(input)
    return Reflect.apply(fetch, this, [input, ...rest])
  }
})()
