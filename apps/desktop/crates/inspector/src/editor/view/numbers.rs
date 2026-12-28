use super::{EditorState, NUMBER_TO_TEXT, TABULAR_DIGITS};
use gpui::{prelude::*, *};
use gpui_component::ActiveTheme;

pub(super) fn overlay(editor: Entity<EditorState>) -> impl IntoElement {
    canvas(
        |_, _, _| (),
        move |bounds, (), window, cx| {
            let editor = editor.read(cx);
            let Some(range) = editor.visible_row_range() else {
                return;
            };
            let Some(height) = editor.line_height() else {
                return;
            };
            let area = editor.input_bounds();
            let x = area.left() + editor.line_number_width() - NUMBER_TO_TEXT;
            let font = Font {
                features: TABULAR_DIGITS.clone(),
                ..font(cx.theme().font_family.clone())
            };
            let color = rgb(if cx.theme().is_dark() {
                0x9a9ba1
            } else {
                0x808080
            })
            .into();
            let mask = ContentMask {
                bounds: bounds.intersect(&area),
            };
            let labels = labels(editor, range);
            window.with_content_mask(Some(mask), |window| {
                for (line, y) in labels {
                    let number: SharedString = line.to_string().into();
                    let run = TextRun {
                        len: number.len(),
                        font: font.clone(),
                        color,
                        background_color: None,
                        underline: None,
                        strikethrough: None,
                    };
                    let label = window
                        .text_system()
                        .shape_line(number, px(11.), &[run], None);
                    let origin = point(x - label.width, y);
                    let _ = label.paint(origin, height, TextAlign::Left, None, window, cx);
                }
            });
        },
    )
    .absolute()
    .inset_0()
    .size_full()
}

pub(in crate::editor) fn labels(
    editor: &EditorState,
    range: std::ops::Range<usize>,
) -> Vec<(usize, Pixels)> {
    let mut labels = Vec::new();
    let map = editor.display_map();
    let mut index = map.buffer_line_to_display_row(range.start);
    while index < map.display_row_count() {
        let row = map.display_row_to_buffer_line(index);
        if row >= range.end {
            break;
        }
        let Some(rows) = map.buffer_line_to_display_row_range(row) else {
            break;
        };
        if rows.end <= index {
            break;
        }
        index = rows.end;
        let Some(rect) = editor.row_bounds(row) else {
            continue;
        };
        labels.push((row + 1, rect.top()));
    }
    labels
}
