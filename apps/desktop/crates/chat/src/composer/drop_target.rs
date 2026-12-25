use crate::upload::MAX_FILES;
use anyhow::ensure;
use desktop_core::WorkspaceFile;
use desktop_transcript::ComposerFile;
use desktop_ui::{column, icon};
use gpui::{App, Div, ExternalPaths, FontWeight, prelude::*, px};
use gpui_component::ActiveTheme;
use gpui_kit_assets::IconName;
use std::path::PathBuf;

pub fn dropped_paths(paths: &[PathBuf], slots: usize) -> anyhow::Result<Vec<&PathBuf>> {
    ensure!(!paths.is_empty(), "Choose a file on this device.");
    let mut selected = Vec::new();
    for path in paths {
        if selected.contains(&path) {
            continue;
        }
        ensure!(
            selected.len() < slots.min(MAX_FILES),
            "Attach up to {MAX_FILES} files per message."
        );
        ensure!(
            ComposerFile::accepts_path(path),
            "Choose a file on this device."
        );
        selected.push(path);
    }
    Ok(selected)
}

pub fn drop_overlay(slots: usize, cx: &App) -> Div {
    column()
        .absolute()
        .inset_0()
        .invisible()
        .drag_over::<ExternalPaths>(move |style, paths, _, _| {
            if dropped_paths(paths.paths(), slots).is_ok() {
                style.visible()
            } else {
                style
            }
        })
        .drag_over::<WorkspaceFile>(move |style, file, _, _| {
            if slots > 0 && file.attachable().is_ok() {
                style.visible()
            } else {
                style
            }
        })
        .p(px(16.))
        .bg(cx.theme().background.opacity(0.92))
        .child(
            column()
                .size_full()
                .rounded(px(16.))
                .border_2()
                .border_dashed()
                .border_color(cx.theme().primary.opacity(0.8))
                .justify_center()
                .items_center()
                .gap(px(10.))
                .text_size(px(20.))
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(cx.theme().foreground)
                .child(icon(IconName::Paperclip, 30.).text_color(cx.theme().muted_foreground))
                .child("Drop to attach"),
        )
}

#[cfg(test)]
mod tests {
    use super::dropped_paths;
    use std::path::PathBuf;

    fn file(name: &str) -> PathBuf {
        if cfg!(windows) {
            PathBuf::from("C:/test").join(name)
        } else {
            PathBuf::from("/test").join(name)
        }
    }

    #[test]
    fn a_drop_never_silently_uploads_just_the_first_files_that_fit() {
        let paths = [file("A.txt"), file("B.txt")];
        assert!(dropped_paths(&paths, 1).is_err());
        assert!(dropped_paths(&paths, 0).is_err());
        assert_eq!(dropped_paths(&paths, 2).unwrap().len(), 2);
    }

    #[test]
    fn repeated_paths_consume_one_slot_in_the_order_the_user_dropped_them() {
        let paths = [file("Z.txt"), file("Z.txt"), file("A.txt")];
        assert_eq!(dropped_paths(&paths, 2).unwrap(), [&paths[0], &paths[2]]);
    }

    #[test]
    fn the_whole_drop_needs_valid_local_paths_even_when_space_remains() {
        assert!(dropped_paths(&[], 2).is_err());
        assert!(dropped_paths(&[file("A.txt"), "relative.txt".into()], 2).is_err());
        assert!(dropped_paths(&[file("../B.txt")], 1).is_err());
    }
}
