use super::GAP;
use desktop_ui::{ActionButton, SystemIcon, material, muted, row, system_icon};
use gpui::{prelude::*, *};
use gpui_component::{
    ActiveTheme, Sizable,
    button::{ButtonCustomVariant, ButtonVariants},
    input::{Input, InputState},
    tooltip::Tooltip,
};
use gpui_kit_assets::IconName as I;

pub(super) const ACCESSORY_SIZE: Pixels = px(20.);
const HEIGHT: Pixels = px(24.);
const MIN_FIELD_WIDTH: Pixels = px(144.);
const MIN_COUNT_WIDTH: Pixels = px(24.);
const FULL_COUNT_WIDTH: Pixels = px(92.);
const NEXT_WIDTH: Pixels = px(53.);
const CLOSE_WIDTH: Pixels = px(39.);

pub(super) enum Count {
    Searching,
    Matches(usize),
    Selected { index: usize, total: usize },
}

pub(super) fn line() -> Div {
    row()
        .w_full()
        .min_w_0()
        .flex_none()
        .gap(GAP)
        .flex_wrap()
        .justify_end()
}

pub(super) fn field<E: IntoElement>(
    state: &Entity<InputState>,
    title: &'static str,
    suffix: impl FnOnce(Pixels, &App) -> E + 'static,
) -> ContainerQuery {
    let state = state.clone();
    container_query(move |size, window, cx| {
        let focused = state.focus_handle(cx).is_focused(window);
        let theme = cx.theme();
        let fill = if theme.is_dark() {
            theme.background.blend(white().opacity(0.09))
        } else {
            white()
        };
        let input = Input::new(&state)
            .xsmall()
            .aria_label(title)
            .appearance(false)
            .py_0()
            .pl(px(7.))
            .gap(px(4.))
            .text_size(px(13.))
            .line_height(px(16.))
            .bg(fill)
            .rounded(px(7.))
            .border_1()
            .border_color(material::label(cx).opacity(0.18))
            .when(focused, |input| {
                input.border_color(theme.primary.opacity(0.8)).shadow(vec![
                    BoxShadow::new(px(0.), px(0.), theme.primary.opacity(0.42))
                        .spread_radius(px(2.)),
                ])
            })
            .suffix(suffix(size.width, cx));
        Styled::h(input, HEIGHT)
    })
    .h(HEIGHT)
    .flex_1()
    .min_w(MIN_FIELD_WIDTH)
    .max_w_full()
}

impl Count {
    pub(super) fn render(self, width: Pixels, cx: &App) -> Stateful<Div> {
        let available = width - MIN_FIELD_WIDTH + MIN_COUNT_WIDTH;
        let label: SharedString = match self {
            Self::Searching => "Searching…".into(),
            Self::Matches(0) => "No matches".into(),
            Self::Matches(1) => "1 match".into(),
            Self::Matches(total) => format!("{total} matches").into(),
            Self::Selected { index, total } => format!("{index}/{total}").into(),
        };
        let text = match self {
            Self::Searching if available < FULL_COUNT_WIDTH => "…".into(),
            Self::Matches(total) if available < FULL_COUNT_WIDTH => total.to_string().into(),
            _ => label.clone(),
        };
        muted(text, cx)
            .id("find-count")
            .role(Role::Label)
            .aria_label(label.clone())
            .max_w(available)
            .mr(px(4.))
            .truncate()
            .text_size(px(11.))
            .tooltip(move |window, cx| Tooltip::new(label.clone()).build(window, cx))
    }
}

pub(super) fn navigation(next: ActionButton, close: ActionButton, cx: &App) -> Div {
    let close = close
        .accessibility_label("Close Find")
        .tooltip("Close Find (Esc)")
        .child(symbol("xmark", I::X));
    row()
        .flex_none()
        .gap(GAP)
        .w(NEXT_WIDTH + GAP + CLOSE_WIDTH)
        .min_w(NEXT_WIDTH + GAP + HEIGHT)
        .max_w(relative(0.3))
        .child(text_button(next, "Next", NEXT_WIDTH, cx))
        .child(
            button(close, CLOSE_WIDTH, px(21.), cx)
                .flex_1()
                .min_w_0()
                .mt(px(1.)),
        )
}

pub(super) fn text_button(
    action: ActionButton,
    title: &'static str,
    width: Pixels,
    cx: &App,
) -> ActionButton {
    let label = div()
        .text_size(px(13.))
        .line_height(px(16.))
        .pt(px(1.))
        .child(title);
    button(
        action.accessibility_label(title).child(label),
        width,
        HEIGHT,
        cx,
    )
}

pub(super) fn replace_all(button: ActionButton, width: Pixels, cx: &App) -> ActionButton {
    let (title, size) = if width < px(180.) {
        ("All", px(32.))
    } else {
        ("Replace All", px(68.))
    };
    accessory(button, cx)
        .w(size)
        .accessibility_label("Replace All")
        .tooltip("Replace All")
        .child(div().text_size(px(11.)).child(title))
}

pub(super) fn disclosure(expanded: bool, cx: &App) -> Stateful<Div> {
    let (name, fallback, width, hint) = if expanded {
        ("chevron.down", I::ChevronDown, px(40.), "Hide Replace")
    } else {
        ("chevron.right", I::ChevronRight, px(34.), "Show Replace")
    };
    let surface = button_fill(cx);
    let button = toggle("find-replace", hint, cx)
        .role(Role::Button)
        .aria_label("Show Replace")
        .aria_expanded(expanded)
        .child(symbol(name, fallback))
        .text_color(material::label(cx).opacity(0.9))
        .hover(|s| s.bg(surface.blend(material::label(cx).opacity(0.05))))
        .active(|s| s.bg(surface.blend(material::label(cx).opacity(0.14))));
    capsule(button, width, px(22.), cx)
        .min_w(HEIGHT)
        .max_w(relative(0.1))
}

pub(super) fn accessory(button: ActionButton, cx: &App) -> ActionButton {
    button
        .custom(
            ButtonCustomVariant::new(cx)
                .foreground(cx.theme().muted_foreground)
                .hover(cx.theme().foreground.opacity(0.08))
                .active(cx.theme().foreground.opacity(0.14)),
        )
        .p_0()
        .h(ACCESSORY_SIZE)
        .rounded(px(4.))
}

pub(super) fn option_button(
    id: &'static str,
    label: &'static str,
    checked: bool,
    cx: &App,
) -> Stateful<Div> {
    let tint = if checked {
        cx.theme().link
    } else {
        cx.theme().muted_foreground
    };
    toggle(id, label, cx)
        .role(Role::CheckBox)
        .aria_label(label)
        .aria_toggled(if checked {
            Toggled::True
        } else {
            Toggled::False
        })
        .size(ACCESSORY_SIZE)
        .rounded(px(4.))
        .text_color(tint)
        .when(checked, |s| s.bg(tint.opacity(0.12)))
        .hover(|s| s.bg(tint.opacity(0.18)))
        .active(|s| s.bg(tint.opacity(0.24)))
}

fn toggle(id: &'static str, hint: &'static str, cx: &App) -> Stateful<Div> {
    row()
        .id(id)
        .tab_index(0)
        .justify_center()
        .flex_none()
        .cursor_default()
        .focus_visible(|s| s.border_2().border_color(cx.theme().primary))
        .on_mouse_down(MouseButton::Left, |_, window, _| window.prevent_default())
        .tooltip(move |window, cx| Tooltip::new(hint).build(window, cx))
}

fn symbol(name: &'static str, fallback: I) -> SystemIcon {
    system_icon(name, fallback, 17).points(13).natural_size()
}

fn button(button: ActionButton, width: Pixels, height: Pixels, cx: &App) -> ActionButton {
    let surface = button_fill(cx);
    let style = ButtonCustomVariant::new(cx)
        .foreground(material::label(cx).opacity(0.9))
        .hover(surface.blend(material::label(cx).opacity(0.05)))
        .active(surface.blend(material::label(cx).opacity(0.14)));
    capsule(button.custom(style).p_0(), width, height, cx)
}

fn capsule<T: Styled>(button: T, width: Pixels, height: Pixels, cx: &App) -> T {
    let shade = black().opacity(if cx.theme().is_dark() { 0.24 } else { 0.1 });
    button
        .w(width)
        .h(height)
        .flex_none()
        .rounded_full()
        .bg(button_fill(cx))
        .shadow(vec![
            BoxShadow::new(px(0.), px(1.), shade).blur_radius(px(2.)),
            BoxShadow::new(px(0.), px(0.), shade).spread_radius(px(0.5)),
        ])
}

fn button_fill(cx: &App) -> Hsla {
    if cx.theme().is_dark() {
        cx.theme().background.blend(white().opacity(0.16))
    } else {
        white()
    }
}
