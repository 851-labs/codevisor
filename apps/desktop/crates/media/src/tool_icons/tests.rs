use super::{ToolIcon, image_format};
use gpui::ImageFormat;
use std::io::Cursor;
use url::Url;

#[test]
fn site_icon_is_scoped_to_the_origin_and_theme() {
    let url = Url::parse("https://www.example.org:8080/path?q=one#two").unwrap();
    let site = ToolIcon::site(&url).unwrap();
    assert_eq!(
        site.path(true),
        "/v1/tool-icons/site?origin=https%3A%2F%2Fwww.example.org%3A8080&theme=dark"
    );
    assert_eq!(
        site.path(false),
        "/v1/tool-icons/site?origin=https%3A%2F%2Fwww.example.org%3A8080&theme=light"
    );
    for address in [
        "file:///private/document.txt",
        "https://user:token@example.org/path",
        "data:text/plain,content",
    ] {
        assert!(ToolIcon::site(&Url::parse(address).unwrap()).is_none());
    }
    assert!(!format!("{site:?}").contains("example"));
}

#[test]
fn mcp_identifiers_are_single_segments_and_host_hints_are_optional() {
    assert_eq!(
        ToolIcon::mcp("docs & notes", Some("Docs.Example.org"))
            .unwrap()
            .path(false),
        "/v1/tool-icons/mcp/docs%20%26%20notes?host=docs.example.org&theme=light"
    );
    assert_eq!(
        ToolIcon::mcp("mail", None).unwrap().path(true),
        "/v1/tool-icons/mcp/mail?theme=dark"
    );
    for id in ["", ".", "..", "line\nbreak", "  "] {
        assert!(ToolIcon::mcp(id, None).is_none());
    }
    for host in [
        "https://example.org",
        "docs.example.org/credentials",
        "user@host",
        "docs.example.org?token",
        "bad\thost",
        "host%2ftoken",
    ] {
        assert_eq!(
            ToolIcon::mcp("tools", Some(host)).unwrap().path(true),
            "/v1/tool-icons/mcp/tools?theme=dark"
        );
    }
}

#[test]
fn application_uses_bundle_and_executable_identities_on_their_own_machine() {
    let app = ToolIcon::application("dev.example.Reader", Some("/Apps/Read & Write.app")).unwrap();
    assert_eq!(
        app.path(false),
        "/v1/tool-icons/app?bundleId=dev.example.Reader&path=%2FApps%2FRead%20%26%20Write.app"
    );
    assert_eq!(app.path(true), app.path(false));
    assert_eq!(
        ToolIcon::application("dev.example.Reader", Some("../other.app"))
            .unwrap()
            .path(false),
        "/v1/tool-icons/app?bundleId=dev.example.Reader"
    );
    let exe = r"C:\Apps\Reader.exe";
    let windows = ToolIcon::application(exe, Some(exe)).unwrap();
    assert_eq!(
        windows.path(false),
        "/v1/tool-icons/app?bundleId=C%3A%5CApps%5CReader.exe&path=C%3A%5CApps%5CReader.exe"
    );
    for (id, path) in [
        ("app", None),
        ("dev..reader", None),
        ("dev.reader/hidden", None),
        (exe, Some(r"C:\Other.exe")),
        (r"\\host\app.exe", None),
        (r"C:\..\bad.exe", None),
    ] {
        assert!(ToolIcon::application(id, path).is_none());
    }
    assert!(!format!("{windows:?}").contains("Reader"));
}

#[test]
fn untrusted_images_must_match_the_claimed_format_and_fit_the_limit() {
    fn png(side: u32) -> Vec<u8> {
        let mut bytes = Cursor::new(Vec::new());
        image::DynamicImage::new_rgba8(side, 2)
            .write_to(&mut bytes, image::ImageFormat::Png)
            .unwrap();
        bytes.into_inner()
    }
    let tiny = png(16);
    assert!(matches!(
        image_format("image/png; charset=binary", &tiny),
        Some(ImageFormat::Png)
    ));
    assert!(image_format("image/png", &png(2049)).is_none());
    assert!(image_format("image/png", b"not png").is_none());
    assert!(image_format("image/x-icon", &tiny).is_none());
    assert!(image_format("image/svg+xml", b"<svg/>").is_none());
}
