use super::{Edit, Entry, Tree};
use crate::{paths, widgets::label};
use desktop_ui::{icon, material, row, system_icon};
use gpui::{prelude::*, *};
use gpui_component::{ActiveTheme, Sizable, input::Input};
use gpui_kit_assets::IconName as I;

const ROW_GAP: Pixels = px(1.);
pub(super) const ROW_STEP: Pixels = px(23.);

fn disclosure_padding(scale: f32) -> Pixels {
    px((3.5 * scale).round() / scale)
}

impl Entry {
    pub(super) fn row_id(&self) -> ElementId {
        let kind = usize::from(self.is_directory) + 2 * usize::from(self.is_symbolic_link);
        (SharedString::from(self.path.clone()), kind).into()
    }
}

#[derive(Clone, Copy)]
struct Selection {
    emphasized: bool,
    joins_above: bool,
    joins_below: bool,
}

impl Tree {
    pub(super) fn entry_row(
        &self,
        index: usize,
        focused: bool,
        scale: f32,
        cx: &App,
    ) -> Stateful<Div> {
        let item = &self.model.rows[index];
        let entry = &item.entry;
        let open = !self.model.searching && self.model.open.contains(&entry.path);
        let selection = self.selection_look(index, focused);
        let highlighted = selection.is_some_and(|look| look.emphasized);
        let secondary = if highlighted {
            cx.theme().primary_foreground.opacity(0.75)
        } else if self.compact {
            material::panel_detail(cx)
        } else {
            material::secondary(cx)
        };
        let title = if self.model.searching {
            paths::relative(&self.model.root, &entry.path)
        } else {
            entry.name.clone()
        };
        let renaming = matches!(&self.form, Some(Edit::Rename(path)) if path == &entry.path);
        row()
            .id(entry.row_id())
            .group("file-entry")
            .role(Role::Button)
            .aria_label(title.clone())
            .aria_selected(selection.is_some())
            .when(entry.is_directory, |s| s.aria_expanded(open))
            .relative()
            .w_full()
            .h(ROW_STEP)
            .when_else(
                scale.round() == 1.,
                |row| row.pt(ROW_GAP),
                |row| row.pb(ROW_GAP),
            )
            .min_w_0()
            .pl(px(4. + 14. * item.depth as f32))
            .pr(px(6.))
            .text_size(px(13.))
            .cursor_pointer()
            .text_color(if highlighted {
                cx.theme().primary_foreground
            } else {
                material::label(cx)
            })
            .child(background(selection, cx))
            .child(self.disclosure(entry, open, scale).text_color(secondary))
            .child(
                div()
                    .flex_none()
                    .mr(px(6.))
                    .text_color(secondary)
                    .child(file_icon(entry, 15., cx)),
            )
            .when_else(
                renaming,
                |s| s.child(self.rename_field(cx)),
                |s| s.child(label(title).text_ellipsis_middle()),
            )
            .when(entry.is_symbolic_link, |s| {
                s.child(icon(I::Link, 10.).ml(px(5.)))
            })
    }

    fn disclosure(&self, entry: &Entry, open: bool, scale: f32) -> Div {
        let slot = row()
            .size(px(10.))
            .flex_none()
            .justify_center()
            .mr(disclosure_padding(scale));
        if !entry.is_directory {
            return slot;
        }
        if self.loading.contains_key(&entry.path) {
            return slot.child(icon(I::LoaderCircle, 13.));
        }
        let (name, fallback) = if open {
            ("chevron.down", I::ChevronDown)
        } else {
            ("chevron.right", I::ChevronRight)
        };
        slot.child(
            div()
                .relative()
                .when(scale.round() == 1., |slot| slot.top(-ROW_GAP))
                .child(
                    system_icon(name, fallback, 10)
                        .points(9.5)
                        .weight(FontWeight::SEMIBOLD)
                        .natural_size(),
                ),
        )
    }

    fn rename_field(&self, cx: &App) -> Stateful<Div> {
        div()
            .id("rename")
            .flex_1()
            .min_w_0()
            .text_color(cx.theme().foreground)
            .on_click(|_, _, cx| cx.stop_propagation())
            .child(Input::new(&self.field).xsmall().text_size(px(12.)))
    }

    fn selection_look(&self, index: usize, focused: bool) -> Option<Selection> {
        let selected = |ix: usize| {
            self.model
                .rows
                .get(ix)
                .is_some_and(|r| self.model.selection.contains(&r.entry.path))
        };
        selected(index).then(|| Selection {
            emphasized: focused,
            joins_above: index > 0 && selected(index - 1),
            joins_below: selected(index + 1),
        })
    }
}

fn background(selection: Option<Selection>, cx: &App) -> Div {
    let background = div().absolute().top_0().left_0().right_0();
    let Some(look) = selection else {
        return background
            .bottom(ROW_GAP)
            .rounded(px(8.5))
            .group_hover("file-entry", |s| s.bg(material::label(cx).opacity(0.06)));
    };
    let fill = material::list_selection(look.emphasized, cx);
    let divider = if look.emphasized {
        white().opacity(0.18)
    } else {
        material::label(cx).opacity(0.06)
    };
    background
        .bg(fill)
        .bottom(if look.joins_below { px(0.) } else { ROW_GAP })
        .when(!look.joins_above, |s| s.rounded_t(px(6.)))
        .when(!look.joins_below, |s| s.rounded_b(px(6.)))
        .when(look.joins_below, |s| {
            s.child(
                div()
                    .absolute()
                    .bottom_0()
                    .left(px(8.))
                    .right(px(8.))
                    .h(ROW_GAP)
                    .bg(divider),
            )
        })
}

pub(super) fn file_icon(entry: &Entry, size: f32, cx: &App) -> AnyElement {
    if !entry.is_directory {
        return desktop_icons::file(&entry.name, size, cx);
    }
    FolderIcon { size }.into_any_element()
}

#[derive(IntoElement)]
struct FolderIcon {
    size: f32,
}

impl RenderOnce for FolderIcon {
    fn render(self, window: &mut Window, cx: &mut App) -> impl IntoElement {
        let slot = div().size(px(self.size)).relative();
        if let Some(image) = desktop_ui::folder_icon(self.size, window.scale_factor(), cx) {
            return slot.child(img(image).absolute().size_full());
        }
        fallback_folder(slot)
    }
}

fn fallback_folder(slot: Div) -> Div {
    let face = linear_gradient(
        180.,
        linear_color_stop(rgb(0x7dd2f6), 0.),
        linear_color_stop(rgb(0x46a5d1), 1.),
    );
    slot.child(
        div()
            .absolute()
            .left(px(1.))
            .top(px(2.))
            .w(relative(0.4))
            .h(px(3.))
            .rounded_t(px(1.))
            .bg(rgb(0x70c7ee)),
    )
    .child(
        div()
            .absolute()
            .left(px(1.))
            .right(px(1.))
            .top(px(3.))
            .bottom(px(2.))
            .rounded(px(1.))
            .bg(rgb(0x50b5e3))
            .child(
                div()
                    .absolute()
                    .left_0()
                    .right_0()
                    .top(px(2.))
                    .bottom_0()
                    .rounded(px(1.))
                    .bg(face),
            ),
    )
}

#[cfg(test)]
mod tests {
    use super::Entry;

    #[test]
    fn file_labels_align_to_physical_pixels_including_fractional_scales() {
        use super::disclosure_padding;
        use gpui::px;
        assert_eq!(disclosure_padding(1.), px(4.));
        assert_eq!(disclosure_padding(1.25) * 1.25, px(4.));
        assert_eq!(disclosure_padding(1.5) * 1.5, px(5.));
        assert_eq!(disclosure_padding(2.), px(3.5));
    }

    #[test]
    fn actions_identify_the_path_and_kind_even_after_a_listing_moves() {
        let mut entry = Entry {
            name: "guide".into(),
            path: "/project/src/guide".into(),
            is_directory: false,
            is_symbolic_link: false,
        };
        let file = entry.row_id();
        assert_eq!(file, entry.row_id());
        entry.path = "/project/test/guide".into();
        assert_ne!(file, entry.row_id());
        entry.path = "/project/src/guide".into();
        entry.is_directory = true;
        assert_ne!(file, entry.row_id());
        entry.is_directory = false;
        entry.is_symbolic_link = true;
        assert_ne!(file, entry.row_id());
    }
}
