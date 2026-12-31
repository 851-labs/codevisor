if (process.argv[2] === "acp") await import("./fake-acp.mjs")
else await import("./fake-opencode-server.mjs")
