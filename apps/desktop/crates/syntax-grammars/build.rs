use std::{path::Path, process::Command};

fn main() {
    let vendor = Path::new("../../../../packages/swift/CodeHighlighter/Vendor");
    let catalog = "../../syntax/grammars.mjs";
    println!("cargo:rerun-if-changed={catalog}");
    println!("cargo:rerun-if-changed={}", vendor.display());
    let list = Command::new("node")
        .args([catalog, "--files"])
        .arg(std::env::var_os("OUT_DIR").unwrap())
        .output()
        .expect("Node is required to read the syntax grammar list");
    assert!(
        list.status.success() && !list.stdout.is_empty(),
        "{}",
        String::from_utf8_lossy(&list.stderr)
    );
    let sources = String::from_utf8(list.stdout).unwrap();
    let mut build = cc::Build::new();
    build
        .files(sources.lines())
        .include(vendor.join("runtime/lib/include"))
        .include(vendor.join("runtime/lib/src"))
        .include(vendor.join("typescript/typescript/src"))
        .warnings(false)
        .debug(false)
        .flag_if_supported("-std=gnu11")
        .flag_if_supported("/std:c11")
        .flag_if_supported("/bigobj")
        .compile("codevisor_grammars");
}
