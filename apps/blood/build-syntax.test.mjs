import assert from "node:assert/strict"
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync
} from "node:fs"
import { tmpdir } from "node:os"
import { basename, dirname, join } from "node:path"
import { test } from "node:test"

import { buildSyntax, macFlags, nativeBuildEnv, stamp } from "./build-syntax.mjs"

test("native builds use the Blood target when Node and Blood have different architectures", () => {
  assert.deepEqual(macFlags(["x86_64"], "arm64"), ["-arch", "x86_64", "-mmacosx-version-min=15.0"])
  assert.deepEqual(macFlags(["arm64"], "x64", "15.2.1"), [
    "-arch",
    "arm64",
    "-mmacosx-version-min=15.2.1"
  ])
  const universal = ["x86_64", "arm64"]
  assert.equal(macFlags(universal, "arm64")[1], "arm64")
  assert.equal(macFlags(universal, "x64")[1], "x86_64")
  assert.throws(() => macFlags(["i386"], "arm64"), /architecture/)
  assert.throws(() => macFlags(["arm64"], "arm64", "unknown"), /target/)
})

test("native archives depend on contents and tool settings including same-size edits", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "blood-syntax-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, "source.cpp")
  const settings = ["clang", "17", ["-arch", "arm64"]]
  writeFileSync(file, "a")
  utimesSync(file, 10, 10)
  const first = stamp(settings, [file])
  utimesSync(file, 20, 20)
  assert.equal(stamp(settings, [file]), first)
  assert.notEqual(stamp(["clang", "18", settings[2]], [file]), first)
  assert.notEqual(stamp(["clang", "17", ["-arch", "x86_64"]], [file]), first)
  writeFileSync(file, "b")
  utimesSync(file, 10, 10)
  assert.notEqual(stamp(settings, [file]), first)
})

test("Windows prepends native directories to a single case-insensitive LIB", () => {
  const env = Object.freeze({
    Path: "VS;LLVM",
    Lib: "MSVC;Windows Kits",
    INCLUDE: "headers",
    LIBPATH: "metadata",
    LIBRARY_PATH: "unix"
  })
  const paths = Object.freeze(["C:\\build dir\\syntax", "D:\\grammars"])
  assert.deepEqual(nativeBuildEnv(paths, env, "win32"), {
    Path: "VS;LLVM",
    LIB: "C:\\build dir\\syntax;D:\\grammars;MSVC;Windows Kits",
    INCLUDE: "headers",
    LIBPATH: "metadata",
    LIBRARY_PATH: "unix"
  })
  assert.deepEqual(nativeBuildEnv([], env, "win32"), env)
  assert.deepEqual(nativeBuildEnv(["one"], {}, "win32"), { LIB: "one" })
})

test("Unix preserves the developer environment and uses colon-separated LIBRARY_PATH", () => {
  const env = { LIB: "unchanged", LIBRARY_PATH: "/old:/sdk", PATH: "/bin" }
  for (const platform of ["darwin", "linux"]) {
    assert.deepEqual(nativeBuildEnv(["/one", "/two"], env, platform), {
      ...env,
      LIBRARY_PATH: "/one:/two:/old:/sdk"
    })
    assert.deepEqual(nativeBuildEnv([], env, platform), env)
    assert.deepEqual(nativeBuildEnv(["/one"], {}, platform), { LIBRARY_PATH: "/one" })
  }
})

test("Windows compiles C grammars and C++ host separately and archives all objects", async (t) => {
  const { build, commands, source } = fixture(t)
  const [syntax, grammars] = await build()
  const c = commands.filter(({ tool }) => tool === "clang")
  const cpp = commands.filter(({ tool }) => tool === "cl.exe")
  const archives = commands.filter(({ tool }) => tool === "lib.exe")

  assert.deepEqual(c.map(inputName), ["lib.c", "parser.c", "swift-scanner.c"])
  assert.deepEqual(cpp.map(inputName), ["query.cpp", "syntax_host.cpp"])
  for (const { args } of [...c, ...cpp]) {
    assert.ok(args.includes(join(source.vendor, "runtime/lib/include")))
    assert.ok(!args.includes("-fPIC"))
    assert.match(args.at(-1), /\.obj$/)
  }
  for (const { args } of c) {
    assert.ok(args.includes("--target=x86_64-pc-windows-msvc"))
    assert.ok(args.includes("-fms-runtime-lib=static"))
    assert.ok(args.includes("-std=gnu11"))
    assert.ok(args.includes("-Dstatic_assert=_Static_assert"))
    assert.ok(args.includes("-DTREE_SITTER_HIDE_SYMBOLS"))
    assert.ok(args.includes(join(source.vendor, "runtime/lib/src")))
    assert.ok(args.includes(join(source.vendor, "typescript/typescript/src")))
  }
  for (const { args } of cpp) {
    for (const flag of ["/std:c++17", "/EHsc", "/utf-8", "/MT", "/DNOMINMAX", "/c"]) {
      assert.ok(args.includes(flag), flag)
    }
    assert.ok(args.at(-1).startsWith("/Fo"))
    assert.ok(!args.includes("-o"))
    assert.ok(!args.some((arg) => arg.includes("ALLOW_COMPILER_AND_STL_VERSION_MISMATCH")))
    assert.ok(!args.includes("-Dstatic_assert=_Static_assert"))
  }
  assert.equal(archives.length, 2)
  assert.deepEqual(
    archives[0].args.slice(2),
    c.map(({ args }) => args.at(-1))
  )
  assert.deepEqual(
    archives[1].args.slice(2),
    cpp.map(({ args }) => args.at(-1).slice(3))
  )
  assert.equal(read(syntax, "codevisor_syntax.lib"), "query|host")
  assert.equal(
    read(grammars, "codevisor_grammars.lib"),
    "runtime|parser|transformed calloc(1, sizeof(struct ScannerState))"
  )
})

test("Windows rejects unsupported architectures before compiling", async (t) => {
  const { system, build, commands } = fixture(t)
  system.arch = "arm64"
  await assert.rejects(build(), /x64/)
  assert.deepEqual(commands, [])
})

test("macOS never substitutes the host architecture when the compiler probe times out", async (t) => {
  const { build, system, commands, folder } = fixture(t, "darwin")
  const probe = system.outputOf
  system.outputOf = (tool) => {
    if (tool === "/usr/bin/lipo") throw Object.assign(new Error("Timed out"), { code: "ETIMEDOUT" })
    return probe(tool)
  }
  await assert.rejects(build(), { code: "ETIMEDOUT" })
  assert.deepEqual(commands, [])
  assert.throws(() => readdirSync(folder), { code: "ENOENT" })
  system.outputOf = probe
  await build()
  const compile = commands.find(({ tool }) => tool === "cc")
  assert.equal(compile.args[compile.args.indexOf("-arch") + 1], "arm64")
})

for (const platform of ["linux", "darwin"]) {
  test(platform + " builds position-independent objects and Unix archives", async (t) => {
    const { build, commands } = fixture(t, platform)
    const [syntax, grammars] = await build()
    assert.equal(read(syntax, "libcodevisor_syntax.a"), "query|host")
    assert.equal(
      read(grammars, "libcodevisor_grammars.a"),
      "runtime|parser|transformed calloc(1, sizeof(struct ScannerState))"
    )
    for (const { tool, args } of commands) {
      if (tool === "ar") {
        assert.equal(args[0], "rcs")
        continue
      }
      assert.ok(args.includes("-fPIC"))
      assert.ok(args.includes(tool === "cc" ? "-std=gnu11" : "-std=c++17"))
      assert.equal(args.includes("-arch"), platform === "darwin")
      if (platform === "darwin") assert.equal(args[args.indexOf("-arch") + 1], "arm64")
      assert.match(args.at(-1), /\.o$/)
    }
  })
}

test("scanner upgrades must still allocate a complete Swift parser state", async (t) => {
  const { build, source } = fixture(t)
  const prepare = source.grammarFiles.bind(source)
  source.grammarFiles = (work) => {
    const files = prepare(work)
    writeFileSync(files.at(-1), "return calloc(0, sizeof(struct OtherState));")
    return files
  }
  await assert.rejects(build, /Swift scanner/)
  source.grammarFiles = (work) => prepare(work).slice(0, -1)
  await assert.rejects(build, /Swift scanner/)
  source.grammarFiles = (work) => {
    const files = prepare(work)
    writeFileSync(files.at(-1), "return calloc( 1, sizeof(struct ScannerState) );")
    return files
  }
  const [, grammars] = await build()
  assert.equal(
    read(grammars, "codevisor_grammars.lib"),
    "runtime|parser|return calloc( 1, sizeof(struct ScannerState) );"
  )
})

test("cache hits skip compilation and only affected archives change", async (t) => {
  const { build, commands, source, system } = fixture(t)
  const first = await build()
  commands.length = 0
  assert.deepEqual(await build(), first)
  assert.deepEqual(commands, [])

  writeFileSync(source.syntaxHost, "edit")
  const host = await build()
  assert.notEqual(host[0], first[0])
  assert.equal(host[1], first[1])

  writeFileSync(join(source.vendor, "runtime/lib/src/lib.c"), "changed")
  const runtime = await build()
  assert.equal(runtime[0], host[0])
  assert.notEqual(runtime[1], host[1])

  const originalVersion = system.outputOf
  system.outputOf = (tool) => (tool === "cl.exe" ? "MSVC version 19" : originalVersion(tool))
  const compiler = await build()
  assert.notEqual(compiler[0], runtime[0])
  assert.equal(compiler[1], runtime[1])

  system.env.WindowsSDKVersion = "next"
  const sdk = await build()
  assert.notEqual(sdk[0], compiler[0])
  assert.notEqual(sdk[1], compiler[1])
})

test("concurrent publishers keep the first archive and clean both workspaces", async (t) => {
  const { build, system, folder } = fixture(t)
  const compile = system.compile
  let winner
  system.compile = async (tool, args) => {
    compile(tool, args)
    if (tool !== "lib.exe") return

    system.compile = compile
    writeFileSync(args[1].slice("/OUT:".length), "late writer")
    winner = await build()
  }

  const directories = await build()
  assert.deepEqual(directories, winner)
  assert.match(read(directories[1], "codevisor_grammars.lib"), /^runtime\|parser\|/)
  assert.deepEqual(new Set(readdirSync(folder)), new Set(directories.map((dir) => basename(dir))))
})

test("a failed librarian leaves no cache hit or partial workspace", async (t) => {
  const { build, system, folder } = fixture(t)
  const compile = system.compile
  system.compile = (tool, args) => {
    compile(tool, args)
    if (tool === "lib.exe") throw new Error("archive failed")
  }
  await assert.rejects(build(), /archive failed/)
  assert.deepEqual(readdirSync(folder), [])
  system.compile = compile
  const [syntax] = await build()
  assert.equal(read(syntax, "codevisor_syntax.lib"), "query|host")
})

function fixture(t, platform = "win32") {
  const dir = mkdtempSync(join(tmpdir(), "blood syntax "))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const source = sourceFiles(dir)
  const commands = []
  const system = {
    platform,
    arch: "x64",
    env: {},
    loadSources: () => source,
    outputOf: (tool) => {
      if (tool === "/usr/bin/lipo") return "arm64"
      return tool + " version 18"
    },
    compile: (tool, args) => {
      commands.push({ tool, args })
      if (tool === "lib.exe") return archive(args[1].slice("/OUT:".length), args.slice(2))
      if (tool === "ar") return archive(args[1], args.slice(2))
      const input = args[args.indexOf(tool === "cl.exe" ? "/c" : "-c") + 1]
      const output = tool === "cl.exe" ? args.at(-1).slice(3) : args[args.indexOf("-o") + 1]
      writeFileSync(output, readFileSync(input))
    }
  }
  const build = () => buildSyntax(join(dir, "build"), join(dir, "blood"), system)
  return { build, commands, source, system, folder: join(dir, "syntax") }
}

function sourceFiles(dir) {
  const root = join(dir, "CodeHighlighter")
  const vendor = join(root, "Vendor")
  const native = join(dir, "desktop")
  const syntaxHost = makeInput(dir, "syntax_host.cpp", "host")
  const runtime = makeInput(vendor, "runtime/lib/src/lib.c", "runtime")
  const parser = makeInput(vendor, "swift/src/parser.c", "parser")
  makeInput(vendor, "runtime/lib/include/tree_sitter/api.h", "api")
  makeInput(vendor, "include/CodeHighlighterGrammars.h", "header")
  makeInput(root, "Resources/Queries/example.scm", "query")
  makeInput(dir, "CodevisorTheming/Sources/CodevisorTheming/Resources/Themes/example", "theme")
  makeInput(native, "grammars.mjs", "generator")
  makeInput(native, "query.cpp", "query")
  return {
    root,
    vendor,
    native,
    syntaxHost,
    assets: () => "assets",
    grammarFiles(work) {
      const state = "transformed calloc(0, sizeof(struct ScannerState))"
      const scanner = makeInput(work, "swift-scanner.c", state)
      return [runtime, parser, scanner]
    }
  }
}

function makeInput(dir, name, contents) {
  const path = join(dir, name)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, contents)
  return path
}

function inputName({ tool, args }) {
  return basename(args[args.indexOf(tool === "cl.exe" ? "/c" : "-c") + 1])
}

function archive(output, objects) {
  writeFileSync(output, objects.map((path) => readFileSync(path, "utf8")).join("|"))
}

function read(dir, name) {
  return readFileSync(join(dir, name), "utf8")
}
