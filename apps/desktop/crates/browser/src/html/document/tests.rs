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
    assert_eq!(page.outline.html(), "<p>A &amp; B — 北京</p>");
    assert!(!html.contains("<iframe"));
    assert!(html.contains("default-src 'none'"));
}

#[test]
fn preserves_print_media_on_styles_that_would_hide_screen_content() {
    let page =
        Document::build("<style media='print'>body{display:none}</style><p>Screen</p>").unwrap();

    assert_eq!(
        page.html.strip_prefix(POLICY).unwrap(),
        r#"<style media="print">body{display:none}</style><p>Screen</p>"#
    );
}

#[test]
fn style_media_is_escaped_as_one_attribute_and_other_attributes_are_dropped() {
    let page = Document::build(
        r#"<style type="TeXt/CsS" media='screen&#34;><img src=x>&amp;more'
            onload="run()" nonce="abc">p{color:green}</style>"#,
    )
    .unwrap();

    assert_eq!(
        page.html.strip_prefix(POLICY).unwrap(),
        r#"<style media="screen&quot;&gt;&lt;img src=x&gt;&amp;more">p{color:green}</style>"#
    );
}

#[test]
fn non_css_styles_are_omitted_from_the_document_and_outline() {
    for attributes in [
        "type='text/plain'",
        "media='screen' type='text/cssx'",
        "type='text/css&#34; onload=&#34;run()'",
    ] {
        let page = Document::build(&format!(
            "<style {attributes}>body{{display:none}}<p>Hidden</p></style>\
             <style type=''>p{{color:green}}</style><p>Visible</p>"
        ))
        .unwrap();

        assert_eq!(
            page.html.strip_prefix(POLICY).unwrap(),
            "<style>p{color:green}</style><p>Visible</p>",
            "{attributes}"
        );
        assert_eq!(page.outline.html(), "<p>Visible</p>", "{attributes}");
    }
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
        page.outline.html().split_whitespace().collect::<String>(),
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
        page.outline.html(),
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

#[test]
fn table_of_contents_preserves_only_in_document_navigation() {
    let page = Document::build(
        r##"<base href="https://example.org/"><a href="&#35;Topic%202" target="_blank">Jump</a>
        <a href="#part&amp;two">Next</a><h2 id="Topic 2">Topic</h2>
        <a name="part&amp;two">Last</a><a href="#">Top</a>"##,
    )
    .unwrap();
    for safe in [
        r##"href="#Topic%202""##,
        r##"href="#part&amp;two""##,
        r#"name="part&amp;two""#,
        r##"href="#""##,
    ] {
        assert!(page.html.contains(safe), "{safe}");
    }
    assert!(!page.html.contains("example.org"));
    assert!(!page.html.contains("target="));
}

#[test]
fn cross_document_destinations_never_enter_native_or_simplified_markup() {
    let page = Document::build(
        r#"<a href="notes%20page.html#L12">Notes</a>
        <a href="https://example.org/p?q=1&amp;lang=en">Web</a>"#,
    )
    .unwrap();
    assert_eq!(page.html.matches("href=\"about:blank?").count(), 2);
    for secret in ["notes%20page", "example.org"] {
        assert!(!page.html.contains(secret));
        assert!(!page.outline.html().contains(secret));
    }
}

#[test]
fn saved_copies_have_no_workspace_and_keep_fragment_and_web_actions() {
    let input = r##"<a href="secret.txt">Local</a><a href="#Here">Jump</a>
        <h2 id="Here">Target</h2><a href="https://example.org/p">Site</a>"##;
    let page = Document::prepare(input, false).unwrap();
    assert!(!page.html.contains("secret.txt"));
    assert!(page.html.contains("<a>Local</a>"));
    assert!(page.html.contains(r##"href="#Here""##));
    assert_eq!(page.html.matches("about:blank?cv-link=").count(), 1);
    assert_eq!(
        page.outline.html().matches("about:blank?cv-link=").count(),
        1
    );
}

#[test]
fn outline_targets_are_bounded_and_follow_the_first_heading_or_name() {
    let page = Document::build(
        r##"<p><a href="#South%20Point">Jump</a></p>
        <p>First</p><h2 id="South Point">Second</h2>
        <p id="South Point">Third <a href="#top">Return</a></p>
        <a name="End"></a><p>The end</p>"##,
    )
    .unwrap();
    let outline = page.outline;
    assert_eq!(outline.target("#South%20Point"), Some(1));
    assert_eq!(outline.target("#End"), Some(2));
    assert_eq!(outline.target("#TOP"), Some(0));
    assert_eq!(outline.target("#"), Some(0));
    assert_eq!(outline.target("#missing"), None);
    assert_eq!(outline.target("https://example.org/#End"), None);
    assert!(outline.blocks[1].contains("<h2>Second</h2>"));
    assert!(outline.blocks[0].contains(r##"<a href="#South%20Point">Jump</a>"##));
    let many = (1..2048)
        .map(|id| format!("<p id='{id}'>Part</p>"))
        .collect::<String>();
    let page = Document::build(&many).unwrap();
    assert!(page.outline.blocks.len() <= 97);
    assert_eq!(page.outline.html().matches("Part").count(), 2047);
}
