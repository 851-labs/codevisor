import { type AddressInfo, createServer, type Socket } from "node:net"

export interface FakeListener {
  port: number
  close(): Promise<void>
}

export const listen = (handle: (socket: Socket) => void, port = 0): Promise<FakeListener> => {
  const sockets = new Set<Socket>()
  const server = createServer((socket) => {
    sockets.add(socket)
    socket.on("close", () => sockets.delete(socket))
    handle(socket)
  })
  return new Promise((resolve) =>
    server.listen(port, "127.0.0.1", () =>
      resolve({
        port: portOf(server.address()),
        close: () =>
          new Promise((closed) => {
            for (const socket of sockets) socket.destroy()
            server.close(() => closed())
          })
      })
    )
  )
}

const portOf = (address: AddressInfo | string | null): number =>
  typeof address === "object" && address !== null ? address.port : 0
