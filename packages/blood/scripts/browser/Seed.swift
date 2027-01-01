import AppKit

@_cdecl("seed_page")
func seedPage(port: Int) -> UnsafeMutableRawPointer {
  let connection = ChromiumBrowserConnection(
    host: "127.0.0.1", port: port, usesTLS: false, username: "", password: "")
  let page = connection.makeView(machineId: "demo-machine", address: "http://fixture.test/seed")
  return Unmanaged.passRetained(page).toOpaque()
}
