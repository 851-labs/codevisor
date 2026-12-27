use desktop_ui::{Spinner, choices, column, icon, muted, row, system_icon};
use gpui::{
    App, Div, ElementId, Entity, FontWeight, Pixels, Role, Stateful, Window, div, prelude::*, px,
};
use gpui_component::{
    ActiveTheme as _, Sizable as _,
    button::{Button, ButtonVariants as _},
    input::{Input, InputState},
    tooltip::Tooltip,
};
use gpui_kit_assets::IconName;

pub(crate) fn sheet() -> Div {
    column()
        .size_full()
        .min_h_0()
        .min_w_0()
        .gap(px(12.))
        .p(px(20.))
}

pub(crate) fn menu_sheet() -> Div {
    sheet().gap(px(4.)).p(px(5.)).pb(px(4.)).text_size(px(13.))
}

pub fn project_symbol(image: IconName) -> &'static str {
    match image {
        IconName::Folders => "folder",
        IconName::GitBranchPlus => "arrow.trianglehead.branch",
        IconName::GitBranch => "arrow.triangle.branch",
        IconName::Settings => "gearshape.fill",
        IconName::Plus => "plus",
        _ => "folder.fill",
    }
}

fn menu_image(image: IconName, cx: &App) -> impl IntoElement + use<> {
    system_icon(project_symbol(image), image, 16)
        .points(12)
        .natural_size()
        .color(choices::group_label(cx))
}

pub(crate) fn menu_choice(
    id: impl Into<ElementId>,
    label: String,
    image: IconName,
    selected: bool,
    active: bool,
    cx: &App,
) -> Stateful<Div> {
    option_row(id, px(24.), label, active, cx)
        .aria_selected(selected)
        .rounded(px(6.))
        .gap(px(8.))
        .pl(px(11.))
        .pr(px(2.))
        .when(active, |view| view.aria_active_descendant())
        .when(!active, |view| view.text_color(choices::menu_label(cx)))
        .child(
            row()
                .w(px(14.))
                .mr(px(-2.))
                .flex_none()
                .justify_center()
                .when(selected, |view| {
                    view.child(
                        system_icon("checkmark", IconName::Check, 14)
                            .points(12)
                            .natural_size()
                            .color(choices::menu_label(cx)),
                    )
                }),
        )
        .child(menu_image(image, cx))
}

pub(crate) fn menu_action(
    id: &'static str,
    title: &'static str,
    image: IconName,
    active: bool,
    cx: &App,
) -> Stateful<Div> {
    option_row(id, px(24.), title.into(), active, cx)
        .role(Role::Button)
        .flex_1()
        .pl(px(31.))
        .gap(px(8.))
        .when(!active, |view| view.text_color(choices::menu_label(cx)))
        .child(menu_image(image, cx))
        .child(div().min_w_0().truncate().child(title))
}

pub(crate) fn heading(title: impl Into<gpui::SharedString>) -> Div {
    div()
        .text_size(px(14.))
        .font_weight(FontWeight::SEMIBOLD)
        .child(title.into())
}

pub(crate) fn caption(text: impl Into<gpui::SharedString>, cx: &App) -> Div {
    muted(text, cx).text_size(px(12.)).line_height(px(16.))
}

pub(crate) fn card(cx: &App) -> Div {
    column()
        .w_full()
        .rounded(px(10.))
        .border_1()
        .border_color(cx.theme().border)
        .bg(cx.theme().background)
        .overflow_hidden()
}

pub(crate) fn button(id: &'static str, label: &'static str) -> Button {
    Button::new(id).small().label(label).rounded(px(6.))
}

pub(crate) fn tool(id: &'static str, image: IconName, label: &'static str) -> Button {
    Button::new(id)
        .small()
        .ghost()
        .icon(icon(image, 15.))
        .tooltip(label)
        .accessibility_label(label)
}

pub(crate) fn spinner(label: &'static str, cx: &App) -> Div {
    row()
        .gap(px(7.))
        .justify_center()
        .child(Spinner::new().small())
        .child(caption(label, cx))
}

pub(crate) fn error(message: &str, cx: &App) -> Div {
    row()
        .gap(px(6.))
        .text_color(cx.theme().danger)
        .text_size(px(12.))
        .child(icon(IconName::TriangleAlert, 14.))
        .child(
            div()
                .min_w_0()
                .flex_1()
                .id("project-error")
                .role(Role::Alert)
                .max_h(px(64.))
                .overflow_y_scroll()
                .line_height(px(16.))
                .child(message.to_owned()),
        )
}

pub(crate) fn field(
    placeholder: &'static str,
    window: &mut Window,
    cx: &mut App,
) -> Entity<InputState> {
    cx.new(|cx| InputState::new(window, cx).placeholder(placeholder))
}

pub(crate) fn search(input: &Entity<InputState>, cx: &App) -> Input {
    Input::new(input)
        .small()
        .cleanable(true)
        .prefix(icon(IconName::Search, 14.).text_color(cx.theme().muted_foreground))
}

pub(crate) fn focus(input: &Entity<InputState>, window: &mut Window, cx: &mut App) {
    input.update(cx, |input, cx| input.focus(window, cx));
}

pub(crate) fn option_row(
    id: impl Into<ElementId>,
    height: Pixels,
    label: String,
    active: bool,
    cx: &App,
) -> Stateful<Div> {
    row()
        .id(id)
        .w_full()
        .h(height)
        .min_w_0()
        .px(px(8.))
        .gap(px(7.))
        .role(Role::ListBoxOption)
        .aria_label(label.clone())
        .aria_selected(active)
        .tooltip(move |window, cx| Tooltip::new(label.clone()).build(window, cx))
        .rounded(px(5.))
        .cursor_pointer()
        .when(active, |item| item.bg(cx.theme().list_active))
        .when(!active, |item| {
            item.hover(|style| style.bg(cx.theme().list_hover))
        })
}
