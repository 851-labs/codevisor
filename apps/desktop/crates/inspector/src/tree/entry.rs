use super::{Edit, Entry, Tree};
use crate::{paths, widgets::label};
use desktop_ui::{icon, row};
use gpui::{prelude::*, *};
use gpui_component::{ActiveTheme, Sizable, input::Input};
use gpui_kit_assets::IconName as I;

const ROW_HEIGHT: Pixels = px(22.);
const ROW_GAP: Pixels = px(1.);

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
    pub(super) fn entry_row(&self, index: usize, focused: bool, cx: &App) -> Stateful<Div> {
        let item = &self.model.rows[index];
        let entry = &item.entry;
        let open = !self.model.searching && self.model.open.contains(&entry.path);
        let selection = self.selection_look(index, focused);
        let highlighted = selection.is_some_and(|look| look.emphasized);
        let secondary = if highlighted {
            cx.theme().primary_foreground.opacity(0.75)
        } else {
            cx.theme().muted_foreground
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
            .h(ROW_HEIGHT + ROW_GAP)
            .min_w_0()
            .pl(px(4. + 14. * item.depth as f32))
            .pr(px(6.))
            .text_size(px(13.))
            .cursor_pointer()
            .when(highlighted, |s| s.text_color(cx.theme().primary_foreground))
            .child(background(selection, cx))
            .child(self.disclosure(entry, open).text_color(secondary))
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

    fn disclosure(&self, entry: &Entry, open: bool) -> Div {
        let slot = row().size(px(10.)).flex_none().justify_center().mr(px(3.5));
        if !entry.is_directory {
            return slot;
        }
        let glyph = if self.loading.contains_key(&entry.path) {
            I::LoaderCircle
        } else if open {
            I::ChevronDown
        } else {
            I::ChevronRight
        };
        slot.child(icon(glyph, 13.))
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
            .rounded(px(6.))
            .group_hover("file-entry", |s| s.bg(cx.theme().foreground.opacity(0.05)));
    };
    let (fill, divider) = if look.emphasized {
        (cx.theme().primary, white().opacity(0.18))
    } else {
        (
            cx.theme().foreground.opacity(0.11),
            cx.theme().foreground.opacity(0.06),
        )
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
    let face = linear_gradient(
        180.,
        linear_color_stop(rgb(0x7dd2f6), 0.),
        linear_color_stop(rgb(0x46a5d1), 1.),
    );
    div()
        .size(px(size))
        .relative()
        .child(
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
        .into_any_element()
}

#[cfg(test)]
mod tests {
    use super::Entry;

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
