import { buildBrowserHost, buildDesktop, compile } from "./windows-helper-compiler.mjs"

compile("processes", "", "codevisor-processes.exe", ["System.Management", "System.Web.Extensions"])
buildDesktop()
buildBrowserHost()
compile("adapter-opencode", "", "codevisor-claude-agent.exe", [])
