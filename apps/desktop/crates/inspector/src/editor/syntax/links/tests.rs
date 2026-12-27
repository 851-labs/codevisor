use super::ranges;

fn captions(source: &str) -> Vec<&str> {
    let spans = ranges(source);
    assert!(spans.windows(2).all(|pair| pair[0].end <= pair[1].start));
    spans.into_iter().map(|span| &source[span]).collect()
}

#[test]
fn repeated_captions_use_their_own_utf8_byte_offsets() {
    let source = r#"🦐 [雪](雪) ![雪](p "雪")"#;
    assert_eq!(ranges(source), [6..9, 18..21]);
}

#[test]
fn only_resolved_reference_captions_are_highlighted() {
    let source = r#"[Read][DOC-1] ![図][doc-1] [Doc-1][] ![doc-1][] [doc-1] ![DOC-1]
[unknown][missing] ![missing]

[doc-1]: guide.md "Title""#;
    assert_eq!(
        captions(source),
        ["Read", "図", "Doc-1", "doc-1", "doc-1", "DOC-1"]
    );
}

#[test]
fn linked_images_split_the_outer_caption_around_the_image_syntax() {
    let source = r#"[See ![図 [v2]](img(2).png "](fake)") **here**](page "Title")"#;
    assert_eq!(captions(source), ["See ", "図 [v2]", " **here**"]);
}

#[test]
fn inline_code_escapes_and_autolinks_interrupt_captions() {
    let source = r#"[\*a`x`b\]c<https://example.org>d\雪](page) ![e`](`f\*g][id]

[id]: img"#;
    assert_eq!(captions(source), ["a", "b", "c", r"d\雪", "e", "f", "g"]);
}

#[test]
fn code_escaped_openers_autolinks_and_empty_labels_add_no_ranges() {
    let source = r#"\[escaped](page) !\[escaped](img) `[code](page)`
<https://example.org> www.example.org a@example.org []() ![](img)

~~~md
[fenced](page) ![fenced](img)
~~~

    [indented](page)

[real](page)"#;
    assert_eq!(captions(source), ["real"]);
}

#[test]
fn large_image_lists_leave_the_main_link_scan_available() {
    let mut source = "![with *emphasis*](icon.png) ".repeat(super::EXTRA_PARSES + 2);
    source.push_str("[Next](#page)");
    let labels = captions(&source);
    assert_eq!(labels.len(), super::EXTRA_PARSES + 1);
    assert_eq!(labels.last(), Some(&"Next"));
}

#[test]
fn alternating_escapes_cannot_create_an_unbounded_decoration_collection() {
    let caption = "x\\*".repeat(super::MAX_CAPTIONS + 1);
    let source = format!("[{caption}](item)");
    assert_eq!(captions(&source).len(), super::MAX_CAPTIONS);
}
