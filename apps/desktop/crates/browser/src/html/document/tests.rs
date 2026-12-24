use super::*;

#[test]
fn preserves_inline_css_content_and_structure_in_one_opaque_document() {
    let page = Document::build(
        r#"<html lang="en"><head><title>Not visible</title>
        <style>.grid > p { background: #2744a9; color: white }</style></head>
        <body><div class="grid"><p style="padding: 4px">A &amp; B — 北京</p></div></body></html>"#,
    )
    .unwrap();
    let html = &page.html;
    assert!(html.starts_with(POLICY));
    assert!(html.contains("<style>.grid > p { background: #2744a9; color: white }</style>"));
    assert!(html.contains(r#"<div class="grid"><p style="padding: 4px">A &amp; B — 北京</p>"#));
    assert_eq!(page.outline.as_ref(), "<p>A &amp; B — 北京</p>");
    assert!(!html.contains("<iframe"));
    assert!(html.contains("default-src 'none'"));
}

#[test]
fn drops_programs_navigation_permissions_and_remote_resources() {
    let page = Document::build(
        r#"<base href="file:///"><meta http-equiv=refresh content="0;url=http://localhost">
        <link rel=preload href="//example.test"><script>fetch('/v1/machines')</script>
        <body onload="alert(1)"><svg><a xlink:href="remote.svg"><script>danger</script></a></svg>
        <iframe src="file:///etc/passwd">hidden</iframe>
        <a download href="https://example.test" ping="http://localhost">Open</a>
        <img alt="Picture" src="../foo" srcset="//external.example" onerror="alert(2)">
        <form action="/submit"><input type="file" autofocus><button>Go</button></form>"#,
    )
    .unwrap();
    let html = &page.html;
    for prohibited in [
        "<base",
        "refresh",
        "localhost",
        "<link",
        "example.",
        "<script",
        "fetch(",
        "onload",
        "onerror",
        "alert",
        "href=",
        "src=",
        "srcset",
        "file",
        "danger",
        "<iframe",
        "download",
        "autofocus",
        "action=",
    ] {
        assert!(!html.contains(prohibited), "{prohibited}");
    }
    assert!(html.contains("<input disabled><button disabled>Go</button>"));
    assert_eq!(
        page.outline.split_whitespace().collect::<String>(),
        "<p>OpenPictureGo</p>"
    );
}

#[test]
fn escaped_attributes_and_malformed_raw_text_cannot_create_a_new_element() {
    let page = Document::build(
        r#"<div title="&quot;><img src=//host>">&lt;link&gt;</div>
        <STYLE>h1::after{content:'</iframe><meta http-equiv=refresh>'}</STyLe>
        <script><!--<script></script><p>Hello</p>"#,
    )
    .unwrap();
    let html = &page.html;
    assert!(html.contains(r#"title="&quot;&gt;&lt;img src=//host&gt;""#));
    assert!(!html.contains("<meta http-equiv=refresh"));
    assert!(!html.contains("<script"));
    assert!(!page.html.contains("</iframe>"));
    assert_eq!(page.html.matches("<meta").count(), 4);
}

#[test]
fn inline_images_require_a_recognized_raster_header_and_pixel_budget() {
    let png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=";
    let page = Document::build(&format!(r#"<img src="{png}">"#)).unwrap();
    assert!(page.html.contains(png));
    for url in [
        "data:image/png;base64,PHN2Zz4=",
        "data:image/svg+xml;base64,PHN2Zz4=",
        "data:text/html,example",
        "blob:uuid",
    ] {
        assert!(!elements::attribute("img", "src", url, &mut 0));
    }
    let mut pixels = 15_999_999;
    assert!(elements::attribute("img", "src", png, &mut pixels));
    assert!(!elements::attribute("img", "src", png, &mut pixels));
}

#[test]
fn excessive_input_output_or_work_never_produces_a_partial_preview() {
    assert!(Document::build(&"a".repeat(MAX_BYTES + 1)).is_none());
    assert!(Document::build(&"& ".repeat(MAX_BYTES / 4)).is_none());
    assert!(Document::build(&"<br>".repeat(MAX_TAGS + 1)).is_none());
}

#[test]
fn simplified_output_keeps_a_flat_document_without_css_or_asset_references() {
    let page = Document::build(
        r#"<style>@import url(http://localhost/theme)</style><header>Release review</header>
        <h1>Heading</h1><article>Builds<b>03</b></article>
        <img src="file:///source" alt="&lt;img src=//remote&gt;">
        <ul><li><a href="file:///tmp">Details</a></li></ul>"#,
    )
    .unwrap();
    assert_eq!(
        page.outline.as_ref(),
        "<p>Release review</p><h1>Heading</h1><p>Builds 03</p><p>&lt;img src=//remote&gt;</p><p>• Details</p>"
    );
}

#[test]
fn tags_with_large_attribute_lists_are_rejected_even_when_unfinished() {
    let fields = (0..20_000)
        .map(|n| format!(" data-{n}"))
        .collect::<String>();
    for delimiter in [" ", "/"] {
        assert!(Document::build(&format!("<input{}", fields.replace(' ', delimiter))).is_none());
    }
    assert!(Document::build(&format!("<img {}>", fields)).is_none());
    assert!(Document::build(&format!("<p>{}</p>", "💜 안녕 ! ".repeat(1024))).is_some());
    let data = "a".repeat(6 * CHUNK);
    let page = Document::build(&format!(r#"<p title="{data}">ok</p>"#)).unwrap();
    assert!(page.html.contains(&data));
}
