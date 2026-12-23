fn main() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("macos") {
        return;
    }
    println!("cargo:rerun-if-changed=src/preview/macos.m");
    cc::Build::new()
        .file("src/preview/macos.m")
        .flag("-fobjc-arc")
        .compile("desktop_inspector");
    for name in [
        "AppKit",
        "AVFoundation",
        "AVKit",
        "PDFKit",
        "Quartz",
        "UniformTypeIdentifiers",
    ] {
        println!("cargo:rustc-link-lib=framework={name}");
    }
}
