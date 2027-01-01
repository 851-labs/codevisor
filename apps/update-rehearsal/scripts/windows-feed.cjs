const dns = require("node:dns")
const lookup = dns.lookup
dns.lookup = (host, ...args) =>
  lookup(host === "updates.codevisor.dev" ? "127.0.0.1" : host, ...args)
