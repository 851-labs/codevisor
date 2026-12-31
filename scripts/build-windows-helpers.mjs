import { buildDesktop, compile } from "./windows-helper-compiler.mjs"

compile("processes", "", "codevisor-processes.exe", ["System.Management", "System.Web.Extensions"])
buildDesktop()
compile("automation", "host", "codevisor-browser-host.exe", ["System.Web.Extensions"])
compile("adapter-opencode", "", "codevisor-claude-agent.exe", [])
