fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("macos") {
        return;
    }
    println!("cargo:rerun-if-changed=src/preview/macos.m");
    println!("cargo:rerun-if-changed=src/preview/frames.inc");
    println!("cargo:rerun-if-changed=src/drag/macos.m");
    println!("cargo:rerun-if-changed=src/sharing/macos.m");
    cc::Build::new()
        .file("src/preview/macos.m")
        .file("src/drag/macos.m")
        .file("src/sharing/macos.m")
        .flag("-fobjc-arc")
        .compile("desktop_media");
    for name in [
        "AppKit",
        "AVFoundation",
        "AVKit",
        "CoreMedia",
        "PDFKit",
        "Quartz",
        "UniformTypeIdentifiers",
    ] {
        println!("cargo:rustc-link-lib=framework={name}");
    }
}
