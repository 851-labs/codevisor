fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    bundle_viewer();
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        let sources = [
            "src/platform/macos/WebView.m",
            "src/platform/macos/Clicks.m",
            "src/platform/macos/Preview.m",
            "src/platform/macos/Cookies.m",
            "src/platform/macos/Download.m",
            "src/platform/macos/Memory.m",
        ];
        for path in sources.into_iter().chain(["src/platform/macos/Browser.h"]) {
            println!("cargo:rerun-if-changed={path}");
        }
        cc::Build::new()
            .files(sources)
            .flag("-fobjc-arc")
            .flag("-fblocks")
            .compile("desktop_browser");
        for framework in ["AppKit", "WebKit", "Network"] {
            println!("cargo:rustc-link-lib=framework={framework}");
        }
    }
}

fn bundle_viewer() {
    use std::{
        env, fs,
        path::{Path, PathBuf},
        process::Command,
    };

    let output = PathBuf::from(env::var_os("OUT_DIR").unwrap()).join("model.js");
    let source = "../../../../packages/model-viewer";
    println!(
        "cargo:rerun-if-changed=../../../../packages/swift/CodevisorUI/Sources/CodevisorUI/Resources/ModelViewer/ThirdPartyNotices.txt"
    );
    println!("cargo:rerun-if-env-changed=CODEVISOR_DESKTOP_MODEL_SCRIPT");
    if let Some(bundle) = env::var_os("CODEVISOR_DESKTOP_MODEL_SCRIPT") {
        let path = Path::new(&bundle);
        println!("cargo:rerun-if-changed={}", path.display());
        fs::copy(path, output).expect("Cannot read 3D preview script");
        return;
    }
    for file in ["build.mjs", "stage.js", "resources.mjs", "markup.mjs"] {
        println!("cargo:rerun-if-changed=src/model/{file}");
    }
    for file in [
        "src/scene.ts",
        "src/model.ts",
        "src/load.ts",
        "package.json",
    ] {
        println!("cargo:rerun-if-changed={source}/{file}");
    }
    let three = Path::new(source).join("node_modules/three/package.json");
    let esbuild = Path::new("../../../../node_modules/esbuild/package.json");
    if !esbuild.exists() || !three.exists() {
        println!(
            "cargo:warning=Install the workspace dependencies with bun install for the WebGL model viewer"
        );
        fs::write(output, "").unwrap();
        return;
    }
    println!("cargo:rerun-if-changed={}", esbuild.display());
    println!("cargo:rerun-if-changed={}", three.display());
    let status = Command::new("node")
        .arg("src/model/build.mjs")
        .arg(output)
        .status()
        .expect("Cannot start the model viewer build");
    assert!(status.success(), "Could not bundle the 3D preview");
}
