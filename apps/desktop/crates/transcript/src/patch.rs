use gpui::{App, Window, div, prelude::*, px};
use gpui_component::diff::{Diff, DiffFile, DiffState};
use std::sync::Arc;

#[derive(IntoElement)]
pub(crate) struct Patch {
    id: String,
    files: Arc<[DiffFile]>,
    lines: usize,
    header: bool,
}

impl Patch {
    pub fn attachment(id: String, files: Arc<[DiffFile]>, lines: usize) -> Self {
        Self {
            id,
            files,
            lines,
            header: true,
        }
    }

    pub fn edit(id: String, files: Arc<[DiffFile]>, lines: usize) -> Self {
        Self {
            id,
            files,
            lines,
            header: false,
        }
    }
}

impl RenderOnce for Patch {
    fn render(self, window: &mut Window, cx: &mut App) -> impl IntoElement {
        let state = window.use_keyed_state(self.id, cx, |_, cx| {
            DiffState::new(self.files.iter().cloned(), cx)
        });
        let height = if self.header {
            (self.lines as f32 * 19.).clamp(100., 320.)
        } else {
            (self.lines as f32 * 20. + 12.).clamp(56., 360.)
        };
        div().w_full().min_w_0().h(px(height)).child(
            Diff::new(&state)
                .header_visible(self.header)
                .render_header_prefix(|file, _, cx| desktop_icons::file(file.path(), 14., cx))
                .size_full(),
        )
    }
}
