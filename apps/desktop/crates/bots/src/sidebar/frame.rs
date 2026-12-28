use super::{Availability, BotNavigation, BotSidebar, Display, Profile, Roster, Row, Status};
use crate::BotsHome;
use anyhow::{Result, bail, ensure};
use desktop_core::{Client, navigation::Machine};
use gpui::{App, Entity, Window};

impl BotSidebar {
    pub fn frame_roster_len(
        &self,
        client: &Client,
        machine: &Machine,
        navigation: &BotNavigation,
        home: &Entity<BotsHome>,
    ) -> Result<Option<usize>> {
        let [server] = self.servers.as_slice() else {
            bail!("The Bots sidebar needs exactly one worktree server.");
        };
        ensure!(
            client.is_worktree_preview()
                && client.matches_server(&machine.id, machine.machine_id.as_deref(), None)
                && server.matches(machine, client)
                && self.display.home == machine.id
                && self.routed
                && self.uses_navigation_feed
                && self.initial.is_none()
                && self.discovery.is_none()
                && self.route_error.is_none()
                && self.saved.is_empty()
                && self.profile.as_ref().is_some_and(Profile::is_current)
                && self
                    .mount
                    .as_ref()
                    .and_then(|mount| mount.upgrade())
                    .as_ref()
                    == Some(home)
                && server
                    .navigation
                    .as_ref()
                    .is_some_and(|current| { current.projection() == navigation.projection() }),
            "The Bots sidebar lost its verified worktree origin."
        );
        ensure!(
            self.opening.is_none()
                && self.pending_open.is_none()
                && self.writing.is_none()
                && self.search.is_none()
                && self.connecting.upgrade().is_none()
                && self.write_error.is_none(),
            "A bot action interrupted the frame."
        );
        let pending = server.loading.is_some() || server.queued.is_some() || self.restore.pending();
        let count = settled_roster(
            &server.status,
            pending,
            self.availability(),
            &self.roster,
            &self.display,
            &self.rows,
        )?;
        ensure!(
            !server.preview_error && self.load_error.is_none(),
            "The Bots sidebar could not load all worktree data."
        );
        ensure!(
            self.list.item_count() == self.rows.len(),
            "The bot list changed."
        );
        Ok(count)
    }

    pub fn frame_portrait_ready(&self, machine: &str, session: &str, cx: &mut App) -> Result<bool> {
        let Some(bot) = self.roster.resolve_session(Some(machine), session) else {
            bail!("The selected bot left the roster.");
        };
        let Some(look) = &bot.mascot else {
            return Ok(true);
        };
        let Some(server) = self.server(machine).filter(|server| server.available()) else {
            bail!("The selected bot’s server became unavailable.");
        };
        server.art.frame_portrait_ready(look, cx)
    }

    pub fn frame_list_ready(&self, visible: bool, window: &Window, cx: &mut App) -> bool {
        if self.focus.is_rendered(window) != visible {
            return false;
        }
        if !visible || self.rows.is_empty() {
            return true;
        }
        let viewport = self
            .list
            .viewport_bounds()
            .intersect(&window.visual_viewport_bounds());
        if viewport.is_empty() {
            return false;
        }
        let start = self.list.logical_scroll_top().item_ix;
        let mut saw_row = false;
        let mut saw_selection = self.display.selected.is_none();
        for (index, &row) in self.rows.iter().enumerate().skip(start) {
            let Some(bounds) = self.list.bounds_for_item(index) else {
                return false;
            };
            if bounds.top() >= viewport.bottom() {
                break;
            }
            if !viewport.intersects(&bounds) {
                continue;
            }
            saw_row = true;
            saw_selection |= self
                .roster
                .bot(row)
                .is_some_and(|bot| self.display.selected(bot));
            if !self.frame_row_ready(row, cx) {
                return false;
            }
            if bounds.bottom() >= viewport.bottom() {
                break;
            }
        }
        saw_row && saw_selection
    }

    fn frame_row_ready(&self, row: Row, cx: &mut App) -> bool {
        let Row::Bot(index) = row else {
            return !matches!(row, Row::Saved(..));
        };
        let Some(conversation) = self.roster.conversations.get(index) else {
            return false;
        };
        let Some(mascot) = &conversation.bot.mascot else {
            return true;
        };
        let Some(server) = self.server(&conversation.bot.server_id) else {
            return false;
        };
        let motion = self
            .roster
            .motion(conversation, self.display.selected(&conversation.bot));
        server.art.figure(mascot, motion, cx).is_some()
    }
}

fn settled_roster(
    status: &Status,
    pending: bool,
    availability: Availability,
    roster: &Roster,
    display: &Display,
    rows: &[Row],
) -> Result<Option<usize>> {
    ensure!(
        display.window_selection
            && (display.selected.is_none()
                || roster
                    .active()
                    .next()
                    .is_some_and(|first| display.selected(first))),
        "Unexpected bot selection during capture."
    );
    match status {
        Status::Failed(_) => bail!("The bot roster failed to load."),
        Status::SectionsUnavailable => bail!("Bot sections failed to load."),
        Status::Pending | Status::Checking => return Ok(None),
        Status::Ready => {}
    }
    if pending {
        return Ok(None);
    }
    let count = roster.conversations.len();
    let expected = if count == 0 {
        Availability::Empty
    } else {
        Availability::Unselected
    };
    ensure!(
        availability == expected
            && !roster.needs_activity(&display.home)
            && rows.is_empty() == (count == 0)
            && rows == roster.rows(display),
        "The bot roster does not match the displayed worktree."
    );
    for conversation in &roster.conversations {
        conversation.bot.require_machine(&display.home)?;
    }
    Ok(Some(count))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::conversation::{Bot, Navigation};
    use serde_json::json;

    fn display() -> Display {
        let mut display = Display::new("desk");
        display.window_selection = true;
        display
    }

    fn roster(machine: &str, archived: bool) -> Roster {
        let bot: Bot = serde_json::from_value(json!({
            "id":"rover", "name":"Rover", "serverId": machine,
            "sessionId":"session", "workspaceId":"workspace", "harnessId":"local",
            "isArchived": archived, "createdAt":""
        }))
        .unwrap();
        let nav = Navigation::from_verified(&Default::default());
        let mut roster = Roster::default();
        roster.replace("desk", nav.snapshot("desk", vec![bot]));
        roster
    }

    #[test]
    fn empty_home_requires_a_successful_roster_and_sections_with_no_pending_refresh() {
        let display = display();
        let empty = Roster::default();
        let check = |status: &Status, pending| {
            settled_roster(status, pending, Availability::Empty, &empty, &display, &[])
        };
        for status in [Status::Pending, Status::Checking] {
            assert_eq!(check(&status, false).unwrap(), None);
        }
        assert_eq!(check(&Status::Ready, true).unwrap(), None);
        assert_eq!(check(&Status::Ready, false).unwrap(), Some(0));
        for status in [
            Status::SectionsUnavailable,
            Status::Failed("offline".into()),
        ] {
            assert!(check(&status, false).is_err());
        }
        for unavailable in [
            Availability::Loading,
            Availability::Offline,
            Availability::Unselected,
            Availability::Failed("unavailable".into()),
        ] {
            assert!(
                settled_roster(&Status::Ready, false, unavailable, &empty, &display, &[]).is_err()
            );
        }
    }

    #[test]
    fn a_real_roster_requires_current_unselected_rows_even_for_archived_bots() {
        let display = display();
        for archived in [false, true] {
            let roster = roster("desk", archived);
            let rows = roster.rows(&display);
            let check = |status: &Status, pending| {
                settled_roster(
                    status,
                    pending,
                    Availability::Unselected,
                    &roster,
                    &display,
                    &rows,
                )
            };
            assert_eq!(check(&Status::Ready, false).unwrap(), Some(1));
            assert_eq!(check(&Status::Ready, true).unwrap(), None);
            assert_eq!(check(&Status::Checking, false).unwrap(), None);
            assert!(check(&Status::SectionsUnavailable, false).is_err());
            assert!(check(&Status::Failed("offline".into()), false).is_err());
            assert!(
                settled_roster(
                    &Status::Ready,
                    false,
                    Availability::Empty,
                    &roster,
                    &display,
                    &rows
                )
                .is_err()
            );
            assert!(
                settled_roster(
                    &Status::Ready,
                    false,
                    Availability::Unselected,
                    &roster,
                    &display,
                    &[]
                )
                .is_err()
            );
        }
    }

    #[test]
    fn saved_rows_a_foreign_bot_or_an_unexpected_selection_cannot_stand_in_for_the_local_roster() {
        let mut display = display();
        let check = |roster: &Roster, display: &Display, rows: &[Row]| {
            settled_roster(
                &Status::Ready,
                false,
                Availability::Unselected,
                roster,
                display,
                rows,
            )
        };
        let local = roster("desk", false);
        assert!(check(&local, &display, &[Row::Saved(0, 0)]).is_err());
        let foreign = roster("other", false);
        assert!(check(&foreign, &display, &foreign.rows(&display)).is_err());
        display.selected = Some(local.active().next().unwrap().session_key());
        assert_eq!(
            check(&local, &display, &local.rows(&display)).unwrap(),
            Some(1)
        );
        display.selected = Some("desk|other".into());
        assert!(check(&local, &display, &local.rows(&display)).is_err());
    }
}
