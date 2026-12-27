use crate::picker::{Entry, Page, ProjectPicker};
use desktop_ui::choices::PopupPicker;
use gpui::{App, Pixels, Window, px};

const ROW: f32 = 24.;
const BAR_AND_FOOTER: f32 = 74.;
const DIVIDER: f32 = 11.;
const MIN_WIDTH: f32 = 220.;
const MAX_WIDTH: f32 = 402.;
const CHROME: f32 = 114.;

fn list_height(count: usize, favorites: usize, notice: bool) -> Pixels {
    let divider = if favorites > 0 && favorites < count {
        DIVIDER
    } else {
        0.
    };
    let extra = if notice { 68. } else { 0. };
    let list = if count == 0 { 64. } else { ROW * count as f32 };
    px((BAR_AND_FOOTER + list + divider + extra).min(430.))
}

fn fit(title: Pixels) -> Pixels {
    (title + px(CHROME))
        .ceil()
        .clamp(px(MIN_WIDTH), px(MAX_WIDTH))
}

impl PopupPicker for ProjectPicker {
    fn popup_gap(&self) -> Pixels {
        px(13.)
    }

    fn popup_width(&self, window: &Window, _: &App) -> Pixels {
        if !self.entry.shows_projects() {
            return px(MIN_WIDTH);
        }
        let style = window.text_style();
        let measure = |title: &str| {
            let line = title.lines().next().unwrap_or_default();
            window
                .text_system()
                .layout_line(line, px(13.), &[style.to_run(line.len())], None)
                .width
        };
        let mut widest = measure("Manage projects…");
        for choice in &self.choices.rows {
            let Some(project) = choice.project() else {
                continue;
            };
            let mut width = measure(&project.name);
            if choice.member(self.machine_id()).is_none() {
                width += measure("Set Up…");
            }
            widest = widest.max(width);
            if widest >= px(MAX_WIDTH - CHROME) {
                break;
            }
        }
        fit(widest)
    }

    fn popup_height(&self, _: &App) -> Option<Pixels> {
        let location =
            matches!(self.entry, Entry::PendingLocation(_)) || !self.entry.shows_projects();
        let height = match &self.page {
            Page::Projects => {
                let rows = &self.choices.rows;
                let favorites = rows.iter().take_while(|item| item.favorite).count();
                list_height(rows.len(), favorites, self.busy() || self.error.is_some())
            }
            Page::Location(_) => list_height(2, 0, false),
            _ if location => px(158.),
            _ => px(292.),
        };
        Some(height)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stable_project_popup_reserves_search_list_and_actions() {
        assert_eq!(list_height(9, 0, false), px(290.));
        assert_eq!(list_height(9, 2, false), px(301.));
        assert_eq!(list_height(2, 2, false), px(122.));
        assert_eq!(list_height(0, 0, false), px(138.));
        assert!(list_height(2, 0, true) > list_height(2, 0, false));
        assert_eq!(list_height(1000, 0, false), px(430.));
    }

    #[test]
    fn menu_width_includes_checkmark_glyph_and_favorite_action() {
        assert_eq!(fit(px(18.)), px(220.));
        assert_eq!(fit(px(111.3)), px(226.));
        assert_eq!(fit(px(1080.)), px(402.));
    }
}
