use super::{Action, Ui, layout, notifications};
use desktop_ui::{
    permissions::{ACCESSIBILITY, FULL_DISK, MICROPHONE, PermissionLink, SCREEN_RECORDING},
    row, system_icon,
};
use gpui::{Div, FontWeight, prelude::*, px};
use gpui_component::ActiveTheme;
use gpui_kit_assets::IconName;

const HOST_GUIDANCE: &str = "This opens settings on this Mac. For Computer Use, grant access to Codevisor on the Mac running your chat.";

pub(super) fn section(ui: &Ui) -> Div {
    let ui = ui.local();
    let mut rows = platform_rows(&ui);
    rows.push(
        permission(&ui, "bell.badge", IconName::BellDot)
            .child(notifications::permission_row(&ui).flex_1().min_w_0()),
    );
    layout::section(&ui, "Permissions", rows, "")
}

fn platform_rows(ui: &Ui) -> Vec<Div> {
    if cfg!(target_os = "macos") {
        vec![
            settings_link(
                ui,
                FULL_DISK,
                "internaldrive",
                IconName::HardDrive,
                "Agents can reach all your files",
            ),
            settings_link(
                ui,
                SCREEN_RECORDING,
                "rectangle.dashed.badge.record",
                IconName::MonitorDot,
                "Computer Use, live previews, and screen sharing into this Mac",
            ),
            settings_link(
                ui,
                ACCESSIBILITY,
                "accessibility",
                IconName::Accessibility,
                "Computer Use clicks and typing, and remote control during screen sharing",
            ),
        ]
    } else if cfg!(windows) {
        vec![settings_link(
            ui,
            MICROPHONE,
            "mic",
            IconName::Mic,
            "Lets you use your microphone for calls.",
        )]
    } else {
        vec![]
    }
}

fn settings_link(
    ui: &Ui,
    link: PermissionLink,
    symbol: &'static str,
    fallback: IconName,
    detail: &'static str,
) -> Div {
    let open = Action::new(move |_, cx| link.open(cx));
    let button = ui
        .button(link.title, "Open Settings…", open)
        .accessibility_label(format!("Open {} settings", link.title))
        .h(px(18.));
    let button = match link {
        SCREEN_RECORDING => button.tooltip(format!(
            "{HOST_GUIDANCE} Restart the host app after granting access."
        )),
        ACCESSIBILITY => button.tooltip(HOST_GUIDANCE),
        FULL_DISK => button.tooltip("Opens Full Disk Access settings on this Mac."),
        _ => button,
    };
    permission(ui, symbol, fallback)
        .child(layout::labels(ui, link.title, detail).font_weight(FontWeight::MEDIUM))
        .child(button)
}

fn permission(ui: &Ui, symbol: &'static str, fallback: IconName) -> Div {
    let side = if cfg!(target_os = "macos") { 26 } else { 14 };
    let icon = system_icon(symbol, fallback, side)
        .points(14)
        .weight(FontWeight::MEDIUM)
        .natural_size();
    row().gap(px(12.)).child(
        row()
            .size(px(26.))
            .flex_none()
            .justify_center()
            .rounded(px(6.))
            .bg(ui.cx.theme().muted_foreground.opacity(0.12))
            .child(icon),
    )
}
