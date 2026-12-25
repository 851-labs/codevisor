use std::time::Duration;

use gpui::{
    App, Easing, Hsla, IntoElement, ParentElement, RenderOnce, Styled, TimedTransformation,
    Transformation, Window, div, svg,
};
use gpui_component::{IconName, IconNamed, Sizable, Size, resolve_icon_path};

#[derive(Default, IntoElement)]
pub struct Spinner {
    size: Size,
    color: Option<Hsla>,
}

impl Spinner {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn color(mut self, color: Hsla) -> Self {
        self.color = Some(color);
        self
    }
}

impl Sizable for Spinner {
    fn with_size(mut self, size: impl Into<Size>) -> Self {
        self.size = size.into();
        self
    }
}

impl RenderOnce for Spinner {
    fn render(self, window: &mut Window, cx: &mut App) -> impl IntoElement {
        let icon = svg()
            .path(resolve_icon_path(IconName::Loader.path(), cx))
            .flex_none()
            .text_color(self.color.unwrap_or_else(|| window.text_style().color));
        let icon = match self.size {
            Size::XSmall => icon.size_3(),
            Size::Small => icon.size_3p5(),
            Size::Medium => icon.size_4(),
            Size::Large => icon.size_6(),
            Size::Size(px) => icon.size(px),
        };
        let spin =
            TimedTransformation::rotation(Duration::from_millis(800), Transformation::default())
                .with_rotation_easing(Easing::EaseInOut)
                .with_max_fps(30.);
        div().child(icon.with_timed_transformation(spin))
    }
}
