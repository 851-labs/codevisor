use super::*;

#[test]
fn a_list_following_prose_has_a_separate_layout_without_changing_its_contents() {
    for marker in ["-", "1.", "1)", "*", "+"] {
        let list = format!("{marker} Choice\n   - Nested");
        let text = format!("## Intro\nPick one\n{list}");
        let first = text.find(&list).unwrap();
        let settled = answer(&text, &[], false);
        assert_eq!(settled.break_before(first), Some(Break::List));
        assert_eq!(settled.break_before(0), None);
        assert_eq!(answer(&text, &[], true).break_before(first), None);
        assert_eq!(
            settled.parts,
            [
                Segment::Markdown(0..first - 1),
                Segment::Markdown(first..text.len())
            ]
        );
        assert_eq!(
            answer(&text, &[], true).parts,
            [Segment::Markdown(0..text.len())]
        );
        assert_eq!(
            project(&text, &[], false).parts,
            [Segment::Markdown(0..text.len())]
        );
    }
}

#[test]
fn adjacent_fragments_keep_prose_and_list_breaks_in_source_coordinates() {
    let paragraph = "🌿".repeat(CHUNK_BYTES / 4);
    let text = format!("{paragraph}\r\n\r\nFollow-up\r\n\r\n- Next");
    let answer = answer(&text, &[], false);
    let middle = text.find("Follow-up").unwrap();
    let list = text.find("- Next").unwrap();
    assert_eq!(answer.parts.len(), 3);
    assert_eq!(answer.break_before(middle), Some(Break::Paragraph));
    assert_eq!(answer.break_before(list), Some(Break::List));
    assert_eq!(answer.break_before(list + 2), None);
    assert_eq!(answer.break_before(0), None);
}

#[test]
fn list_spacing_preserves_references_quotes_and_literal_examples() {
    for text in [
        "Intro\n- [One][ref]\n\n[ref]: https://example.com",
        "Intro\n- [^1]\n\n[^1]: Footnote",
        "~~~\nIntro\n- One\n~~~",
        "> Intro\n> - One",
        "## Intro\n- One",
    ] {
        assert_eq!(
            answer(text, &[], false).parts,
            [Segment::Markdown(0..text.len())]
        );
    }
}

fn image() -> Attachment {
    Attachment {
        file_id: "id".into(),
        name: "image.png".into(),
        kind: "image".into(),
        mime_type: "image/png".into(),
        size_bytes: 1,
    }
}

#[test]
fn code_samples_do_not_consume_attachments_and_tables_keep_their_cells() {
    let link = "![shot](https://attachments.codevisor.invalid/id)";
    let code = format!("\x60{link}\x60\n\n> ~~~\n> {link}\n> ~~~\n\n    {link}");
    assert_eq!(
        project(&code, &[image()], false).parts,
        [Segment::Markdown(0..code.len()), Segment::File(0, None)]
    );
    let table = format!("| Screenshot |\n| -- |\n| {link} |");
    assert_eq!(
        project(&table, &[image()], false).parts,
        [Segment::Markdown(0..table.len())]
    );
}

#[test]
fn repeated_images_keep_each_position_and_streaming_updates_can_finish_a_link() {
    let link = "![shot](https://attachments.codevisor.invalid/id)";
    let text = format!("{link}\n\n🦐\n\n{link}");
    let start = link.len() + 2;
    assert_eq!(
        project(&text, &[image()], true).parts,
        [
            Segment::File(0, Some("shot".into())),
            Segment::Markdown(start..start + 4),
            Segment::File(0, Some("shot".into()))
        ]
    );
    let partial = link.trim_end_matches(')');
    assert_eq!(
        project(partial, &[image()], true).parts,
        [Segment::Markdown(0..partial.len()), Segment::File(0, None)]
    );
}

#[test]
fn reference_images_and_escaped_examples_do_not_produce_extra_cards() {
    let table = "| Preview |\n| --- |\n| ![Shot][shot] |\n\n[shot]: https://attachments.codevisor.invalid/id";
    let layout = project(table, &[image()], false);
    assert_eq!(layout.parts, [Segment::Markdown(0..table.len())]);
    let rendered = layout.display(&(0..table.len()), table);
    assert!(rendered.contains("| [![Shot][shot]](https://attachments.codevisor.invalid/id) |"));
    let linked = "[![Shot](https://attachments.codevisor.invalid/id)](https://example.org)";
    let layout = project(linked, &[image()], false);
    assert_eq!(layout.display(&(0..linked.len()), linked), linked);
    let escaped = r"Show \[Literal](https://attachments.codevisor.invalid/id) and \![Image](https://attachments.codevisor.invalid/id).";
    assert_eq!(
        project(escaped, &[image()], false).parts,
        [Segment::Markdown(0..escaped.len()), Segment::File(0, None)]
    );
}

#[test]
fn captions_belong_to_each_occurrence_and_named_links_stay_in_the_paragraph() {
    let text = "[**Watch** the clip](https://attachments.codevisor.invalid/id)

![](https://attachments.codevisor.invalid/id)";
    let file = Attachment {
        name: "clip.mp4".into(),
        mime_type: "video/mp4".into(),
        kind: "file".into(),
        ..image()
    };
    let files = [file];
    assert_eq!(
        project(text, &files, false).parts,
        [
            Segment::File(0, Some("Watch the clip".into())),
            Segment::File(0, None),
        ]
    );
    let link = "See [recording](https://attachments.codevisor.invalid/id?name=clip.mp4) here.";
    let projection = project(link, &files, false);
    assert_eq!(projection.parts, [Segment::Markdown(0..link.len())]);
    assert_eq!(projection.gallery, [GalleryItem::File(0)]);
}

#[test]
fn local_image_uses_a_pending_card_only_while_streaming() {
    let text = "![Shot](</tmp/screen shot.png>)";
    assert_eq!(
        project(text, &[], true).parts,
        [Segment::Pending("screen shot.png".into())]
    );
    assert_eq!(
        project(text, &[], false).parts,
        [Segment::Markdown(0..text.len())]
    );
    let table = "| A |\n|---|\n|![Shot](./image.png)|";
    assert_eq!(
        project(table, &[], true).parts,
        [Segment::Markdown(0..table.len())]
    );
}

#[test]
fn repeated_reference_images_share_one_embedded_source() {
    let text = "![first][icon] ![second][icon]\n\n[icon]: data:image/svg+xml;base64,PHN2Zy8+";
    let layout = project(text, &[image()], false);
    assert_eq!(layout.files.len(), 2);
    assert_eq!(layout.gallery, [1, 1, 0].map(GalleryItem::File));
    assert!(layout.embedded("codevisor-embedded:0").is_none());
    assert_eq!(
        layout.embedded("codevisor-embedded:1").unwrap().name,
        "Image.svg"
    );
    assert_eq!(
        layout
            .display(&(0..text.len()), text)
            .matches("codevisor-embedded:1")
            .count(),
        2
    );
}

#[test]
fn named_image_links_keep_anchors_even_without_manifest_metadata() {
    let text = "![View](https://attachments.codevisor.invalid/scan?name=source.svg#L31)";
    let layout = project(text, &[], false);
    assert_eq!(layout.gallery("session").next().unwrap().line, Some(31));
}

#[test]
fn embedded_images_and_named_attachments_without_manifest_data_join_the_gallery() {
    let text = "![Drawing](data:image/svg+xml;base64,PHN2Zy8+)\n\n![Plot](https://attachments.codevisor.invalid/x?name=chart.png)";
    let layout = project(text, &[], false);
    assert_eq!(layout.gallery, [0, 1].map(GalleryItem::File));
    assert_eq!(
        layout.parts,
        [
            Segment::File(0, Some("Drawing".into())),
            Segment::File(1, Some("Plot".into())),
        ]
    );
}

#[test]
fn external_images_become_explicit_links_without_changing_code_or_tables() {
    let text = "![Plot](https://example.org/plot.png)\n\n`![Plot](https://example.org/plot.png)`\n\n| A |\n|---|\n| ![Cat][cat] |\n\n[cat]: http://example.org/cat.jpg";
    let layout = project(text, &[], false);
    assert_eq!(
        layout.display(&(0..text.len()), text),
        "[Plot](https://example.org/plot.png)\n\n`![Plot](https://example.org/plot.png)`\n\n| A |\n|---|\n| [Cat][cat] |\n\n[cat]: http://example.org/cat.jpg"
    );
}

#[test]
fn large_settled_documents_split_between_blocks_but_never_inside_a_fence() {
    let code = format!("~~~rust\n{}\n~~~", "🦐".repeat(3000));
    let text = format!("Start\n\n{code}\n\nEnd");
    let segments = project(&text, &[], false).parts;
    let chunks = segments
        .iter()
        .filter_map(|s| match s {
            Segment::Markdown(range) => Some(&text[range.clone()]),
            _ => None,
        })
        .collect::<Vec<_>>();
    assert_eq!(chunks, ["Start", &code, "End"]);
    let references = format!("[link][ref]\n\n{code}\n\n[ref]: https://example.com");
    assert_eq!(
        project(&references, &[], false).parts,
        [Segment::Markdown(0..references.len())]
    );
}

#[test]
fn repeated_local_references_share_a_single_path_and_preserve_all_links() {
    let refs = "![again][path] ".repeat(100);
    let text = format!("{refs}\n\n[path]: dir/{}.png", "a".repeat(256));
    let layout = project(&text, &[], false);
    assert_eq!(layout.gallery.len(), 1);
    assert_eq!(layout.gallery("s").count(), 1);
    assert_eq!(
        layout
            .display(&(0..text.len()), &text)
            .matches("[again][path]")
            .count(),
        100
    );
    assert!(layout.files.is_empty());
}
