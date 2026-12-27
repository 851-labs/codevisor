use super::{
    Desk, Frame, Key, SidebarButton, groups::Saved, machine_detail, sidebar_row, starting,
};
use crate::desk::DeskEvent;
use desktop_ui::icon;
use gpui::{Context, Div, Stateful, prelude::*};
use gpui_component::{ActiveTheme, tooltip::Tooltip};
use gpui_kit_assets::IconName;

impl Desk {
    pub(super) fn saved_row(
        &self,
        saved: &Saved<'_>,
        show_project: bool,
        show_machine: bool,
        frame: &mut Frame<'_>,
        cx: &Context<Self>,
    ) -> Stateful<Div> {
        let offer = saved.offer;
        let request = &saved.request;
        let row = request.row();
        let device = request.device();
        let key = Key::Saved(device.to_owned(), row.id.clone());
        let keys = frame.row(key, false, cx);
        let busy = self
            .connecting_workspace()
            .is_some_and(|pending| pending.same_workspace(request));
        let status = if busy {
            "Connecting…"
        } else {
            offer.status()
        };
        let project = &row.project_name;
        let subtitle = if show_project && !project.is_empty() && project != status {
            format!("{status} · {project}")
        } else {
            status.to_owned()
        };
        let mark = if busy {
            starting(cx)
        } else {
            let symbol = if request.archived() {
                IconName::Archive
            } else {
                IconName::Network
            };
            icon(symbol, 15.)
                .text_color(if offer.connectable {
                    cx.theme().primary
                } else {
                    cx.theme().muted_foreground
                })
                .into_any_element()
        };
        let line = sidebar_row(
            format!("saved-workspace-{}-{device}-{}", device.len(), row.id),
            &row.title,
            subtitle,
            false,
            mark,
            cx,
        );
        let line = line.when(show_machine, |line| {
            let owner = offer.owner();
            let symbol = self.sidebar_symbols.symbol(owner, None);
            line.child(machine_detail(
                &owner.server,
                &offer.machine,
                symbol,
                &row.id,
                cx,
            ))
        });
        let label = if busy {
            format!("Connecting to {} on {}", row.title, offer.machine)
        } else if offer.connectable && request.archived() {
            format!(
                "Reconnect to {} to view archived workspace {}",
                offer.machine, row.title
            )
        } else if offer.connectable {
            format!("Reconnect to {} on {}", row.title, offer.machine)
        } else {
            format!("{} on {} is offline", row.title, offer.machine)
        };
        let request = request.clone();
        keys.primary(line, cx)
            .aria_label(label.clone())
            .tooltip(move |w, cx| Tooltip::new(label.clone()).build(w, cx))
            .on_sidebar_action(cx, move |desk, _, _, cx| {
                if desk
                    .workspace_offers()
                    .iter()
                    .any(|offer| offer.contains(&request))
                    && !desk
                        .connecting_workspace()
                        .is_some_and(|pending| pending.same_workspace(&request))
                {
                    cx.emit(DeskEvent::ReconnectWorkspace(request.clone()))
                }
            })
    }
}
