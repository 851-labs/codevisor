fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        let sources = [
            "src/platform/macos/WebView.m",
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
