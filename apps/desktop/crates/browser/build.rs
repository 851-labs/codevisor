fn main() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        println!("cargo:rerun-if-changed=src/platform/macos");
        cc::Build::new()
            .file("src/platform/macos/WebView.m")
            .file("src/platform/macos/Preview.m")
            .file("src/platform/macos/Cookies.m")
            .file("src/platform/macos/Download.m")
            .flag("-fobjc-arc")
            .flag("-fblocks")
            .compile("desktop_browser");
        for framework in ["AppKit", "WebKit", "Network"] {
            println!("cargo:rustc-link-lib=framework={framework}");
        }
    }
}
