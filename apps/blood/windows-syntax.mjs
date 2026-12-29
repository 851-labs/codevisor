import { fileURLToPath } from "node:url"

const script = fileURLToPath(import.meta.url)
const common = ["--target=x86_64-pc-windows-msvc", "-fms-runtime-lib=static", "-DNOMINMAX"]

export function windowsSyntax(arch, env) {
  if (arch !== "x64") throw new Error("Windows syntax requires an x64 developer environment")
  return {
    scripts: [script],
    settings: [
      "INCLUDE",
      "VCToolsInstallDir",
      "VCToolsVersion",
      "WindowsSDKVersion",
      "UCRTVersion",
      "LIB",
      "_LIB_",
      "CL",
      "_CL_"
    ].map((key) => env[key]),
    c: "clang",
    cpp: "cl.exe",
    cFlags: [
      ...common,
      "-fms-extensions",
      "-D_CRT_SECURE_NO_WARNINGS",
      "-DTREE_SITTER_HIDE_SYMBOLS",
      "-Dstatic_assert=_Static_assert"
    ],
    cppFlags: ["/nologo", "/std:c++17", "/O1", "/EHsc", "/utf-8", "/MT", "/DNOMINMAX"],
    cppVersion: [],
    cppObject: (work, input, output) => ["/I", work, "/c", input, "/Fo" + output],
    object: ".obj",
    filename: (name) => name + ".lib",
    archive: (output, objects) => ["lib.exe", ["/NOLOGO", "/OUT:" + output, ...objects]]
  }
}
