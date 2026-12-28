use super::*;

fn record(batch: &mut Batch, language: &str, code: &str) {
    let block = CodeBlock::from_code(code.to_owned(), Some(language.to_owned()));
    batch.record(&block, &block.lang().unwrap(), &block.code());
}

#[test]
fn whole_block_styles_use_exact_language_and_utf8_body_in_both_themes() {
    let code = "/* café\nconst */\nconst n = 42;";
    let mut batch = Batch::default();
    record(&mut batch, "Js", code);
    let entries = highlight(&batch.blocks, &[]);
    let block = CodeBlock::from_code(code, Some("Js"));
    let keyword = code.rfind("const").unwrap();
    let comment = code.find("const").unwrap();
    for (dark, color) in [(false, 0xd73a49), (true, 0xf97583)] {
        let paint = Palette::new(entries.clone(), dark).highlighter;
        let styles = paint(&block);
        let at = |offset| {
            styles
                .iter()
                .find(|(range, _)| range.contains(&offset))
                .and_then(|(_, style)| style.color)
        };
        assert_eq!(at(keyword), Some(rgb(color).into()));
        assert_ne!(at(comment), at(keyword));
        assert!(
            styles
                .iter()
                .all(|(range, _)| code.get(range.clone()).is_some())
        );
        assert!(paint(&CodeBlock::from_code(code, Some("rust"))).is_empty());
        assert!(paint(&CodeBlock::from_code(code.replace("42", "43"), Some("Js"))).is_empty());
    }
}

#[test]
fn unsupported_or_oversized_fences_leave_room_for_a_complete_smaller_block() {
    let mut batch = Batch::default();
    record(&mut batch, "unknown-language", "let x = 4;");
    record(&mut batch, "rust", &"a".repeat(MAX_CODE_BYTES + 1));
    record(&mut batch, "rust", "fn main() {}");
    record(&mut batch, "rust", &"b".repeat(MAX_CODE_BYTES));
    assert_eq!(batch.blocks.len(), 1);
    assert_eq!(batch.blocks[0].code, "fn main() {}");
}

#[test]
fn streaming_reuses_unchanged_fences_and_replaces_the_changed_body() {
    let mut batch = Batch::default();
    record(&mut batch, "rust", "fn main() {}");
    record(&mut batch, "js", "const n = 1;");
    let first = highlight(&batch.blocks, &[]);
    batch.blocks[1].code = "const n = 12;".into();
    let second = highlight(&batch.blocks, &first);
    assert!(Arc::ptr_eq(
        first[0].spans.as_ref().unwrap(),
        second[0].spans.as_ref().unwrap(),
    ));
    let paint = Palette::new(second, false).highlighter;
    assert!(paint(&CodeBlock::from_code("const n = 1;", Some("js"))).is_empty());
    assert!(!paint(&CodeBlock::from_code("const n = 12;", Some("js"))).is_empty());
}
