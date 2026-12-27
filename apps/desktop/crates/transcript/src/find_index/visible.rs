use crate::{markdown::markdown_source, rows::Row};
use gpui_base::text::{
    MarkdownExtensions,
    editor_host::{BlockNode, Paragraph, parse_markdown},
};
use std::sync::Arc;

pub(super) fn row_text(row: &Row, text: &str) -> String {
    let source = markdown_source(row, text);
    let badges = crate::quote::badge::enabled(row);
    std::panic::catch_unwind(move || {
        project(
            &source,
            badges
                .then(crate::quote::badge::extensions)
                .unwrap_or_default()
                .into(),
        )
    })
    .unwrap_or_default()
}

fn project(source: &str, extensions: Arc<MarkdownExtensions>) -> String {
    let Ok(blocks) = parse_markdown(source, extensions) else {
        return String::new();
    };
    let mut result = String::with_capacity(source.len());
    append_blocks(&blocks, &mut result);
    result
}

fn append_blocks(blocks: &[BlockNode], output: &mut String) {
    for block in blocks {
        let start = output.len();
        match block {
            BlockNode::Paragraph(text) | BlockNode::Heading { children: text, .. } => {
                append_text(text, output)
            }
            BlockNode::CodeBlock(code) => output.push_str(&code.code()),
            BlockNode::Custom { node, .. } => output.push_str(node.as_text()),
            BlockNode::Root { children, .. } | BlockNode::Blockquote { children, .. } => {
                append_blocks(children, output)
            }
            BlockNode::List { children, .. }
            | BlockNode::ListItem { children, .. }
            | BlockNode::Surface { children, .. } => {
                append_blocks(children, output);
                continue;
            }
            BlockNode::Table(table) => {
                for row in table.rows() {
                    let mut cells = row;
                    let Some(first) = cells.next() else {
                        continue;
                    };
                    append_text(first, output);
                    for cell in cells {
                        output.push(' ');
                        append_text(cell, output);
                    }
                    output.push('\n');
                }
            }
            _ => {}
        }
        if output.len() > start {
            output.push('\n');
        }
    }
}

fn append_text(text: &Paragraph, output: &mut String) {
    for span in text.children() {
        output.push_str(span.text());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rendered(source: &str) -> String {
        project(source, Arc::default())
    }

    #[test]
    fn wrapped_prose_follows_the_same_line_breaks_as_the_renderer() {
        for newline in ["\n", "\r\n"] {
            let text = ["Blue", "Indigo", "Violet"].join(newline);
            assert_eq!(rendered(&text).trim_end(), "Blue Indigo Violet");
        }
        assert_eq!(rendered("日\n本   語").trim_end(), "日本 語");
        assert_eq!(rendered("Blue  \nIndigo").trim_end(), "Blue\nIndigo");
        assert_eq!(rendered("Blue\n\nIndigo").trim_end(), "Blue\nIndigo");
        assert_eq!(rendered("Blue    Indigo").trim_end(), "Blue Indigo");
    }

    #[test]
    fn table_and_list_markers_never_create_phantom_matches() {
        assert_eq!(rendered("- one\n- two").trim_end(), "one\ntwo");
        assert_eq!(
            rendered("| A | B |\n| - | - |\n| C | D |").trim_end(),
            "A B\nC D"
        );
        assert_eq!(
            rendered("See [this **label**](https://example.com) now").trim_end(),
            "See this label now"
        );
    }

    #[test]
    fn literal_code_keeps_spacing_and_newlines() {
        assert_eq!(
            rendered("before `x    y` after").trim_end(),
            "before x    y after"
        );
        assert_eq!(rendered("~~~\na    b\nc\n~~~").trim_end(), "a    b\nc");
    }
}
