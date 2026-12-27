#[cfg(target_os = "macos")]
mod macos;

use gpui::{App, FontWeight, Hsla, RenderImage, Window, prelude::*};
use gpui_component::{Icon, IconNamed};
use std::sync::Arc;

#[derive(IntoElement)]
pub struct SystemIcon {
    name: &'static str,
    fallback: Icon,
    side: u8,
    points: u8,
    weight: FontWeight,
    color: Option<Hsla>,
}

pub fn system_icon(name: &'static str, fallback: impl IconNamed, side: u8) -> SystemIcon {
    SystemIcon {
        name,
        fallback: crate::icon(fallback, side.into()),
        side,
        points: side,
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
    pub fn points(mut self, size: u8) -> Self {
        self.points = size;
        self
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
        let _ = (self.name, self.side, cx);
        self.fallback.text_color(color).into_any_element()
    }
}
