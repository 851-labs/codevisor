use crate::{TranscriptPane, group::ImageActivity};
use desktop_ui::{Spinner, column, icon, row};
use gpui::{AnyElement, App, Context, FontWeight, Role, prelude::*, px};
use gpui_component::{ActiveTheme, Sizable};
use gpui_kit_assets::IconName;

pub(super) fn plan(markdown: impl IntoElement, cx: &App) -> AnyElement {
    column()
        .id("proposed-plan")
        .role(Role::Group)
        .aria_label("Proposed plan")
        .w_full()
        .min_w_0()
        .gap(px(8.))
        .p(px(12.))
        .border_1()
        .border_color(cx.theme().border)
        .bg(cx.theme().muted.opacity(0.35))
        .rounded(px(8.))
        .child(
            row()
                .gap(px(5.))
                .text_color(cx.theme().muted_foreground)
                .text_size(px(13.))
                .font_weight(FontWeight::SEMIBOLD)
                .child(icon(IconName::ScrollText, 13.))
                .child("Proposed Plan"),
        )
        .child(markdown)
        .into_any_element()
}

pub(super) fn generation(
    activity: ImageActivity,
    id: String,
    expanded: Option<bool>,
    cx: &Context<TranscriptPane>,
) -> AnyElement {
    let symbol = match activity {
        ImageActivity::Generating => Spinner::new().small().into_any_element(),
        ImageActivity::Failed | ImageActivity::Unavailable => {
            icon(IconName::TriangleAlert, 18.).into_any_element()
        }
        _ => icon(IconName::Image, 18.).into_any_element(),
    };
    column()
        .id("image-activity")
        .role(Role::Status)
        .aria_label(activity.label())
        .items_center()
        .justify_center()
        .min_w_0()
        .w_full()
        .min_h(px(180.))
        .gap(px(12.))
        .text_color(cx.theme().muted_foreground)
        .text_size(px(13.))
        .bg(cx.theme().muted.opacity(0.35))
        .rounded(px(12.))
        .child(symbol)
        .child(
            row()
                .gap(px(6.))
                .child(activity.label())
                .when_some(expanded, |line, open| line.child(super::chevron(open))),
        )
        .when_some(expanded, |view, open| {
            view.role(Role::Button)
                .aria_expanded(open)
                .cursor_pointer()
                .hover(|s| s.text_color(cx.theme().foreground))
                .on_click(cx.listener(move |pane, _, _, cx| pane.toggle(&id, cx)))
        })
        .into_any_element()
}
