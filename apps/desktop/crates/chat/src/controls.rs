use desktop_ui::{column, icon, row};
use gpui::{App, Div, ElementId, Role, Stateful, div, prelude::*, px};
use gpui_component::{ActiveTheme, Icon, Sizable, spinner::Spinner, tooltip::Tooltip};
use gpui_kit_assets::IconName;

pub(crate) fn surface(cx: &App) -> Div {
    column()
        .w_full()
        .min_w_0()
        .rounded(px(25.))
        .border_1()
        .border_color(cx.theme().foreground.opacity(0.14))
        .bg(cx.theme().background)
        .shadow_sm()
}

pub(crate) fn tool(
    id: impl Into<ElementId>,
    name: IconName,
    label: &'static str,
    cx: &App,
) -> Stateful<Div> {
    let hover = cx.theme().foreground.opacity(0.06);
    row()
        .id(id)
        .size(px(26.))
        .flex_none()
        .justify_center()
        .rounded_full()
        .cursor_pointer()
        .role(Role::Button)
        .aria_label(label)
        .text_color(cx.theme().muted_foreground)
        .hover(move |s| s.bg(hover))
        .tooltip(move |w, cx| Tooltip::new(label).build(w, cx))
        .child(icon(name, 14.))
}

pub(crate) fn submit(
    id: &'static str,
    name: IconName,
    label: &'static str,
    enabled: bool,
    cx: &App,
) -> Stateful<Div> {
    let theme = cx.theme();
    let active = theme.primary;
    let mut button = row()
        .id(id)
        .size(px(26.))
        .flex_none()
        .justify_center()
        .rounded_full()
        .role(Role::Button)
        .aria_label(label)
        .tooltip(move |w, cx| Tooltip::new(label).build(w, cx))
        .child(icon(name, 15.));
    if enabled {
        button = button
            .cursor_pointer()
            .bg(active.opacity(0.9))
            .hover(move |s| s.bg(active))
            .text_color(theme.primary_foreground);
    } else {
        button = button
            .bg(theme.muted_foreground.opacity(0.16))
            .text_color(theme.muted_foreground.opacity(0.75));
    }
    button
}

pub(crate) fn spinner() -> Div {
    row()
        .size(px(26.))
        .justify_center()
        .child(Spinner::new().small())
}

pub(crate) fn spacer() -> Div {
    div().flex_1().min_w_0()
}

pub(crate) fn harness(id: &str) -> Icon {
    macro_rules! glyphs {
        ($($name:literal),*) => {
            match id {
                $($name => Icon::default().data(include_bytes!(concat!("../../../../../packages/swift/CodevisorUI/Symbols/harness-",$name,".svg"))),)*
                _=> Icon::new(IconName::Sparkles),
            }
        }
    }
    glyphs!(
        "amp",
        "antigravity",
        "auggie",
        "autohand",
        "blackbox",
        "claude-code",
        "cline",
        "codebuddy-code",
        "codex",
        "cortex-code",
        "cursor",
        "devin",
        "dimcode",
        "dirac",
        "factory-droid",
        "gemini",
        "github-copilot-cli",
        "github-copilot",
        "glm-acp-agent",
        "goose",
        "grok-build",
        "harn",
        "junie",
        "kilo",
        "kimchi",
        "kimi",
        "kiro",
        "minimax-code",
        "mistral-vibe",
        "muse-code",
        "nova",
        "opencode",
        "openhands",
        "pi",
        "poolside",
        "qwen-code",
        "sigit",
        "stakpak",
        "vtcode"
    )
    .size(px(13.))
}
