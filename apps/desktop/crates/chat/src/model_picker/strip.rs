use desktop_ui::row;
use gpui::{Context, Div, Pixels, Window, container_query, prelude::*, px};

use super::PickerChip;

const GAP: Pixels = px(10.);
const INSET: Pixels = px(5.);
const ICON: Pixels = px(16.);
const ELLIPSIS: Pixels = px(12.);
const ICON_GAP: Pixels = px(6.);
const INDENT: Pixels = px(2.);
const MODE: Pixels = px(14.);

pub fn picker_strip<T: 'static>(
    cx: &Context<T>,
    content: impl Fn(&T, Div, Pixels, &Window, &mut Context<T>) -> Div + 'static,
) -> impl IntoElement {
    let render = cx.processor(move |view, width: Pixels, window, cx| {
        let controls = row().h_full().flex_none().px(INSET).gap(GAP);
        let available = (width - 2. * INSET).max(px(0.));
        row()
            .size_full()
            .id("composer-model-controls")
            .overflow_x_scroll()
            .child(content(view, controls, available, window, cx))
    });
    container_query(move |size, window, cx| render(size.width, window, cx))
        .mx(-INSET)
        .flex_1()
        .min_w_0()
        .h(px(26.))
}

#[derive(Clone, Copy)]
pub struct ChipLayout {
    model: Pixels,
    parameters: Pixels,
}

impl ChipLayout {
    pub fn new(
        width: Pixels,
        selected: bool,
        summary: Option<&str>,
        mode: bool,
        window: &Window,
    ) -> Self {
        let parameters = summary.filter(|s| !s.is_empty()).map(|text| {
            let line = text.lines().next().unwrap_or_default();
            let run = window.text_style().to_run(line.len());
            window
                .text_system()
                .layout_line(line, px(12.), &[run], None)
                .width
                .ceil()
        });
        Self::fit(width, selected, parameters, mode)
    }

    fn fit(width: Pixels, selected: bool, parameters: Option<Pixels>, mode: bool) -> Self {
        let mut room = width;
        if mode {
            room -= MODE + GAP;
        }
        let min = if selected { ICON } else { ELLIPSIS };
        let Some(text) = parameters else {
            return Self {
                model: room.max(min),
                parameters: px(0.),
            };
        };
        let shared = room - GAP;
        let desired = text + INDENT;
        let cap = (room * 0.4).max(px(30.)).min(shared - min);
        let mut parameters = cap.min(desired).max(ELLIPSIS + INDENT);
        let mut model = (shared - parameters).max(min);
        if selected && model < ICON + ICON_GAP + ELLIPSIS {
            model = ICON;
            parameters = parameters.max((shared - ICON).min(desired));
        }
        Self { model, parameters }
    }

    pub(super) fn show_title(self, chip: &PickerChip<'_>) -> bool {
        match chip {
            PickerChip::Model(Some(_)) => self.model >= ICON + ICON_GAP + ELLIPSIS,
            PickerChip::Mode(_) => false,
            _ => true,
        }
    }

    pub(super) fn width(self, chip: &PickerChip<'_>) -> Pixels {
        let content = match chip {
            PickerChip::Model(_) => self.model,
            PickerChip::Parameters(_) => self.parameters,
            PickerChip::Mode(_) => MODE,
        };
        content + 2. * INSET
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_half_width_chat_keeps_the_harness_and_effort_between_attach_and_send() {
        let layout = ChipLayout::fit(px(138. - 52. - 20.), true, Some(px(26.)), false);
        assert_eq!(layout.model, ICON);
        assert_eq!(layout.parameters, px(28.));
        assert!(!layout.show_title(&PickerChip::Model(Some(("muse", "Muse")))));
        assert!(layout.show_title(&PickerChip::Parameters("High")));
    }

    #[test]
    fn long_settings_leave_room_for_both_titles_and_the_mode_control() {
        let layout = ChipLayout::fit(px(152.), true, Some(px(422.)), true);
        assert!(layout.model >= ICON + ICON_GAP + ELLIPSIS);
        assert!(layout.parameters > ELLIPSIS + INDENT);
        assert_eq!(layout.model + layout.parameters + MODE + 2. * GAP, px(152.));
    }

    #[test]
    fn loading_and_oversubscribed_controls_keep_a_minimum_scroll_target() {
        let layout = ChipLayout::fit(px(0.), false, Some(px(300.)), true);
        assert_eq!(layout.model, ELLIPSIS);
        assert_eq!(layout.parameters, ELLIPSIS + INDENT);
        assert_eq!(ChipLayout::fit(px(180.), true, None, false).model, px(180.));
    }
}

#[cfg(all(test, feature = "ui-frames"))]
mod render_tests;
