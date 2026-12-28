use std::{env, path::PathBuf, process::Command};

fn main() {
    let output = PathBuf::from(env::var_os("OUT_DIR").unwrap());
    let syntax = PathBuf::from("../../syntax");
    let source = PathBuf::from("../../../../packages/swift/CodeHighlighter");
    for path in [
        &syntax,
        &source.join("Resources/Queries"),
        &source.join("Vendor/runtime/lib/include/tree_sitter/api.h"),
        &source.join("Vendor/include/CodeHighlighterGrammars.h"),
        &source.join("../CodevisorTheming/Sources/CodevisorTheming/Resources/Themes"),
    ] {
        println!("cargo:rerun-if-changed={}", path.display());
    }
    let status = Command::new("node")
        .arg(syntax.join("assets.mjs"))
        .arg(output.join("syntax-assets.hpp"))
        .status()
        .expect("Cannot generate syntax tables");
    assert!(status.success());
    cc::Build::new()
        .cpp(true)
        .std("c++17")
        .include(output)
        .include(source.join("Vendor/runtime/lib/include"))
        .include(source.join("Vendor/include"))
        .file(syntax.join("query.cpp"))
        .file(syntax.join("syntax.cpp"))
        .flag_if_supported("/EHsc")
        .flag_if_supported("/utf-8")
        .compile("codevisor_syntax");
}
