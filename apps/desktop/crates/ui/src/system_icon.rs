#[cfg(target_os = "macos")]
mod macos;

use gpui::{App, FontWeight, Hsla, RenderImage, Window, prelude::*};
use gpui_component::{Icon, IconNamed};
use std::sync::Arc;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Sizing {
    Fit,
    Natural,
    Physical,
}

#[derive(IntoElement)]
pub struct SystemIcon {
    name: &'static str,
    fallback: Icon,
    side: u8,
    points: f32,
    sizing: Sizing,
    weight: FontWeight,
    color: Option<Hsla>,
}

pub fn system_icon(name: &'static str, fallback: impl IconNamed, side: u8) -> SystemIcon {
    SystemIcon {
        name,
        fallback: crate::icon(fallback, side.into()),
        side,
        points: side.into(),
        sizing: Sizing::Fit,
        weight: FontWeight::NORMAL,
        color: None,
    }
}

pub fn folder_icon(size: f32, scale: f32, cx: &mut App) -> Option<Arc<RenderImage>> {
    #[cfg(target_os = "macos")]
    {
        macos::folder(size, scale, cx)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (size, scale, cx);
        None
    }
}

impl SystemIcon {
    pub fn points(mut self, size: impl Into<f64>) -> Self {
        let points = size.into();
        if points.is_finite() && points > 0. {
            self.points = points.min(255.) as f32;
        }
        self
    }

    pub fn natural_size(mut self) -> Self {
        self.sizing = Sizing::Natural;
        self
    }

    pub fn physical_size(mut self) -> Self {
        self.sizing = Sizing::Physical;
        self
    }

    #[cfg(any(target_os = "macos", test))]
    fn raster(&self, edge: u32) -> (u8, f32) {
        if self.sizing == Sizing::Physical
            && self.side != 0
            && let Ok(side) = u8::try_from(edge)
        {
            (side, self.points * f32::from(side) / f32::from(self.side))
        } else {
            (self.side, self.points)
        }
    }

    pub fn weight(mut self, weight: FontWeight) -> Self {
        self.weight = weight;
        self
    }

    pub fn color(mut self, color: Hsla) -> Self {
        self.color = Some(color);
        self
    }
}

impl RenderOnce for SystemIcon {
    fn render(self, window: &mut Window, cx: &mut App) -> impl IntoElement {
        let color = self.color.unwrap_or_else(|| window.text_style().color);
        #[cfg(target_os = "macos")]
        if let Some(image) = macos::render(&self, color, window, cx) {
            return gpui::img(image)
                .size(gpui::px(self.side.into()))
                .flex_none()
                .into_any_element();
        }
        #[cfg(not(target_os = "macos"))]
        let _ = (self.name, self.side, self.sizing, cx);
        self.fallback.text_color(color).into_any_element()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use gpui_component::IconName;

    #[test]
    fn toolbar_symbols_rasterize_at_backing_resolution_with_the_same_logical_slot() {
        let icon = system_icon("sidebar.leading", IconName::PanelLeft, 24).points(16.5);
        assert_eq!(icon.raster(48), (24, 16.5));
        let icon = icon.physical_size();
        assert_eq!(icon.raster(48), (48, 33.));
        assert_eq!(icon.raster(24), (24, 16.5));
        assert_eq!(icon.side, 24);
    }

    #[test]
    fn native_points_do_not_change_the_slot_or_the_portable_fallback() {
        let initial = system_icon("magnifyingglass", IconName::Search, 10);
        assert_eq!(initial.points, 10.);
        assert_eq!(initial.sizing, Sizing::Fit);
        let resized = initial.points(9.5).natural_size();
        assert_eq!(resized.sizing, Sizing::Natural);
        assert_eq!(resized.side, 10);
        assert_eq!(resized.points, 9.5);
        let resized = resized
            .points(f32::NAN)
            .points(f32::INFINITY)
            .points(0)
            .points(-1.);
        assert_eq!(resized.points, 9.5);
        assert_eq!(resized.points(256).points, 255.);
    }
}
