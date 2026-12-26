use super::{
    Desk, Frame, Id, Key, RowDetail, ServerState, SidebarButton, groups::Saved, sidebar_row,
    starting,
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
        group: &Id,
        state: &ServerState,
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
        let mut details = vec![status];
        for field in &state.row_details {
            let text = match field {
                RowDetail::Machine if !group.machine_group() => offer.machine.as_str(),
                RowDetail::Project if !matches!(group, Id::Project(_)) => row.project_name.as_str(),
                _ => continue,
            };
            if !text.is_empty() && !details.contains(&text) {
                details.push(text);
            }
        }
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
            details.join(" · "),
            false,
            mark,
            cx,
        );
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
