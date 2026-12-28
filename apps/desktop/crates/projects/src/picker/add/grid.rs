use desktop_ui::{column, folder_icon, icon, row};
use gpui::{
    App, Context, Div, Pixels, Role, SharedString, Size, Stateful, Window, container_query, div,
    img, prelude::*, px,
};
use gpui_component::{ActiveTheme as _, scroll::Scrollbar, tooltip::Tooltip};
use gpui_kit_assets::IconName;

use super::AddProject;
use crate::{catalog::Recent, picker::recent::Retry, widgets::*};

const INSET: Pixels = px(8.);
const GAP: Pixels = px(4.);
const TILE_WIDTH: Pixels = px(96.);
const TILE_HEIGHT: f32 = 100.;
const TILE_PADDING: f32 = 4.;
const ROW_HEIGHT: Pixels = px(TILE_HEIGHT + TILE_PADDING * 2.);
const ICON_SIZE: f32 = 48.;

struct Grid {
    columns: usize,
    column_width: Pixels,
}

impl Grid {
    fn fit(width: Pixels) -> Self {
        let inner = (width - INSET * 2.).max(px(0.));
        let columns = (((inner + GAP) / (TILE_WIDTH + GAP)).floor() as usize).max(1);
        let column_width = ((inner + GAP) / columns as f32 - GAP).floor();
        Self {
            columns,
            column_width,
        }
    }
}

impl AddProject {
    pub(super) fn navigate(&mut self, key: &str) -> Option<usize> {
        let grid = Grid::fit(self.scroll.bounds().size.width);
        self.recent.navigate(key, grid.columns)
    }

    pub(super) fn grid(&self, cx: &Context<Self>) -> Div {
        let grid = column()
            .relative()
            .w_full()
            .h(px(216.))
            .min_h(ROW_HEIGHT + INSET * 2.)
            .rounded(px(10.))
            .bg(cx
                .theme()
                .background
                .blend(cx.theme().foreground.opacity(0.01)))
            .justify_center()
            .items_center()
            .overflow_hidden();
        if let Some((retry, message)) = self.retry() {
            let title = match retry {
                Retry::Projects => "Couldn't Load Projects",
                Retry::Folders => "Couldn't Load Recent Folders",
            };
            return grid.gap(px(8.)).child(caption(title, cx)).child(
                button("retry-recent", "Try Again")
                    .tooltip(message.to_owned())
                    .on_click(cx.listener(|this, _, _, cx| this.confirm(cx))),
            );
        }
        if self.recent.items.is_empty() {
            if self.catalog.is_none() || self.loading.is_some() {
                return grid.child(spinner("Finding Recent Folders", cx));
            }
            return grid.child(caption("No Recent Folders", cx));
        }

        let tiles =
            container_query(cx.processor(|this, size: Size<Pixels>, _, cx| {
                this.tiles(Grid::fit(size.width), cx)
            }));
        grid.child(tiles.size_full())
            .child(Scrollbar::vertical(&self.scroll))
    }

    fn tiles(&self, grid: Grid, cx: &Context<Self>) -> Stateful<Div> {
        row()
            .id("suggestions")
            .role(Role::ListBox)
            .aria_label("Recent folders")
            .size_full()
            .flex_wrap()
            .content_start()
            .items_start()
            .p(INSET)
            .gap(GAP)
            .overflow_y_scroll()
            .track_scroll(&self.scroll)
            .on_click(cx.listener(|this, _, _, cx| {
                this.recent.select(None);
                this.add_error = None;
                cx.notify();
            }))
            .children(self.recent.items.iter().map(|folder| {
                row()
                    .flex_none()
                    .w(grid.column_width)
                    .justify_center()
                    .child(self.tile(folder, cx))
            }))
    }

    fn tile(&self, folder: &Recent, cx: &Context<Self>) -> impl IntoElement + use<> {
        let selected = self.recent.selected() == Some(folder.path.as_str());
        let path = folder.path.clone();
        let clicked_path = path.clone();
        column()
            .id(SharedString::from(format!("recent-{}", folder.path)))
            .w(TILE_WIDTH)
            .max_w_full()
            .h(ROW_HEIGHT)
            .py(px(TILE_PADDING))
            .gap(px(4.))
            .items_center()
            .cursor_pointer()
            .role(Role::ListBoxOption)
            .aria_label(folder.name.clone())
            .aria_description(path.clone())
            .aria_selected(selected)
            .tooltip(move |window, cx| Tooltip::new(path.clone()).build(window, cx))
            .child(
                div()
                    .p(px(4.))
                    .rounded(px(6.))
                    .when(selected, |view| view.bg(cx.theme().list_active))
                    .child(FolderIcon),
            )
            .child(folder_name(folder, selected, cx))
            .on_click(
                cx.listener(move |this, click: &gpui::ClickEvent, window, cx| {
                    cx.stop_propagation();
                    if this.adding.is_some() {
                        return;
                    }
                    window.focus(&this.focus, cx);
                    this.add_error = None;
                    this.recent.select(Some(&clicked_path));
                    if click.click_count() == 2 {
                        this.add(cx);
                    }
                    cx.notify();
                }),
            )
    }
}

fn folder_name(folder: &Recent, selected: bool, cx: &App) -> Div {
    div()
        .max_w_full()
        .px(px(4.))
        .rounded(px(4.))
        .text_size(px(12.))
        .line_height(px(15.))
        .line_clamp(2)
        .text_ellipsis_middle()
        .text_center()
        .overflow_hidden()
        .when(selected, |view| {
            view.bg(cx.theme().primary).text_color(gpui::white())
        })
        .child(folder.name.clone())
}

#[derive(IntoElement)]
struct FolderIcon;

impl RenderOnce for FolderIcon {
    fn render(self, window: &mut Window, cx: &mut App) -> impl IntoElement {
        if let Some(image) = folder_icon(ICON_SIZE, window.scale_factor(), cx) {
            return img(image).size(px(ICON_SIZE)).into_any_element();
        }
        icon(IconName::FolderClosed, ICON_SIZE)
            .text_color(cx.theme().primary)
            .into_any_element()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn columns_fit_the_inset_viewport_with_space_between_tiles() {
        for (viewport, columns, width) in [
            (440., 4, 103.),
            (412., 4, 96.),
            (411., 3, 129.),
            (312., 3, 96.),
            (311., 2, 145.),
            (212., 2, 96.),
            (211., 1, 195.),
            (100., 1, 84.),
            (0., 1, 0.),
        ] {
            let grid = Grid::fit(px(viewport));
            assert_eq!(grid.columns, columns, "viewport {viewport}");
            assert_eq!(grid.column_width, px(width), "viewport {viewport}");
        }
    }
}
