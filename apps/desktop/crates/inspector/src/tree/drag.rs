use super::{Entry, Tree, scope};
use desktop_core::WorkspaceFile;
use desktop_ui::{icon, row};
use gpui::{App, Context, Entity, Pixels, Point, Window, prelude::*, px};
use gpui_component::ActiveTheme;
use gpui_kit_assets::IconName;

impl Tree {
    pub(super) fn workspace_file(&self, entry: &Entry) -> Option<WorkspaceFile> {
        if self.busy || self.form.is_some() || !draggable(&self.model.root, entry) {
            return None;
        }
        WorkspaceFile::new(
            &self.file_source,
            &entry.path,
            &entry.name,
            entry.is_directory,
        )
    }
}

fn draggable(root: &str, entry: &Entry) -> bool {
    !entry.is_symbolic_link && scope::relative(root, &entry.path).is_some()
}

pub(super) fn preview(
    file: &WorkspaceFile,
    _: Point<Pixels>,
    _window: &mut Window,
    cx: &mut App,
) -> Entity<Preview> {
    #[cfg(target_os = "linux")]
    let export = desktop_media::drag::Export::begin(file, _window, cx);
    cx.new(|_| Preview {
        #[cfg(target_os = "linux")]
        export,
        name: file.name().to_owned(),
        folder: file.is_directory(),
    })
}

pub(super) struct Preview {
    #[cfg(target_os = "linux")]
    export: Option<Entity<desktop_media::drag::Export>>,
    name: String,
    folder: bool,
}

impl Render for Preview {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let glyph = if self.folder {
            IconName::Folder
        } else {
            IconName::File
        };
        let preview = row()
            .gap_1()
            .px_2()
            .py_1()
            .max_w(px(240.))
            .rounded_md()
            .border_1()
            .border_color(cx.theme().border)
            .bg(cx.theme().popover)
            .text_color(cx.theme().popover_foreground)
            .text_sm()
            .shadow_md()
            .child(icon(glyph, 14.))
            .child(gpui::div().min_w_0().truncate().child(self.name.clone()));
        #[cfg(target_os = "linux")]
        let preview = preview.when_some(self.export.as_ref(), |preview, export| {
            desktop_media::drag::Export::track(export, preview)
        });
        preview
    }
}

#[cfg(test)]
mod tests {
    use super::{Entry, draggable};

    #[test]
    fn only_ordinary_entries_in_the_checkout_can_start_a_drag() {
        let mut item = Entry {
            path: "/code/dir/report".into(),
            name: "report".into(),
            is_directory: false,
            is_symbolic_link: false,
        };
        assert!(draggable("/code", &item));
        assert!(!draggable("/other", &item));
        item.is_symbolic_link = true;
        assert!(!draggable("/code", &item));
        item.is_symbolic_link = false;
        item.is_directory = true;
        assert!(draggable("/code", &item));
        for path in ["/code-other/report", "/code/../report", "/code/.git/report"] {
            item.path = path.into();
            assert!(!draggable("/code", &item));
        }
    }
}
