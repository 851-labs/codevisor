import Socket from "ws"

import { terminalEndpoint } from "./loopback.mjs"

export class WebSocket extends Socket {
  constructor(url) {
    super(terminalEndpoint(url), {
      agent: false,
      followRedirects: false,
      handshakeTimeout: 7000,
      maxPayload: 8 * 1024 * 1024 + 9,
      perMessageDeflate: false
    })
    this.on("error", () => this.terminate())
  }
}
