use super::Command;
use crate::{BrowserPane, Page, Phase, document::Media, find::Find};

impl BrowserPane {
    pub fn can_execute(&self, command: Command) -> bool {
        let Some(controls) = &self.controls else {
            return false;
        };
        Availability {
            page: &self.page,
            phase: &self.phase,
            has_session: self.session.is_some(),
            find: &controls.find,
            media: &controls.document.media,
            show_downloads: controls.show_downloads,
            viewport: controls.viewport.is_some(),
        }
        .allows(command)
    }
}

struct Availability<'a> {
    page: &'a Page,
    phase: &'a Phase,
    has_session: bool,
    find: &'a Find,
    media: &'a Media,
    show_downloads: bool,
    viewport: bool,
}

impl Availability<'_> {
    fn allows(&self, command: Command) -> bool {
        use Command::*;
        if matches!(self.phase, Phase::Closed) {
            return false;
        }
        let showing = self.has_session && matches!(self.phase, Phase::Showing);
        let history = self.has_session && matches!(self.phase, Phase::Showing | Phase::Failed(_));
        match command {
            Location | Reload | HardReload | Find | UnloadInactive => true,
            Back => history && self.page.back,
            Forward => history && self.page.forward,
            Stop => self.page.loading && (showing || matches!(self.phase, Phase::Opening)),
            DeveloperTools => showing,
            Viewport => showing || self.viewport,
            Next | Previous => !self.find.visible || showing && !self.find.query.is_empty(),
            CloseFind => self.find.visible,
            ZoomIn | ZoomOut => {
                showing && !self.viewport && self.page.zoom_target(command).is_some()
            }
            ZoomMenu | ZoomReset => {
                showing && !self.viewport && self.page.zoom_target(ZoomReset).is_some()
            }
            PictureInPicture => {
                showing && !self.page.loading && (self.media.video || self.media.pip)
            }
            Downloads(show) => show != self.show_downloads,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{Availability, Command::*, Media, Page, Phase};
    use crate::error::PageError;
    use crate::find::Find as PageFind;

    #[test]
    fn navigation_follows_live_history_including_recovery_from_an_error() {
        let mut page = Page::new(None);
        page.back = true;
        page.loading = false;
        let mut state = Availability {
            page: &page,
            phase: &Phase::Failed(PageError::address()),
            has_session: true,
            find: &PageFind::default(),
            media: &Media::default(),
            show_downloads: false,
            viewport: false,
        };
        assert!(state.allows(Back));
        assert!(!state.allows(Forward));
        assert!(!state.allows(Stop));
        assert!(!state.allows(ZoomIn));
        state.has_session = false;
        assert!(!state.allows(Back));
        assert!(state.allows(Reload));
        assert!(state.allows(HardReload));
        state.phase = &Phase::Closed;
        assert!(!state.allows(Reload));
        assert!(!state.allows(Location));
    }

    #[test]
    fn opening_can_be_stopped_but_zoom_waits_for_a_ready_view() {
        let mut state = Availability {
            page: &Page::new(None),
            phase: &Phase::Opening,
            has_session: false,
            find: &PageFind::default(),
            media: &Media::default(),
            show_downloads: false,
            viewport: false,
        };
        assert!(state.allows(Stop));
        state.has_session = true;
        assert!(!state.allows(ZoomIn));
        state.phase = &Phase::Showing;
        assert!(state.allows(ZoomIn));
        assert!(state.allows(ZoomOut));
        assert!(!state.allows(ZoomReset));
        assert!(!state.allows(ZoomMenu));
        state.phase = &Phase::Stopped;
        state.has_session = false;
        assert!(!state.allows(Stop));
        assert!(state.allows(Reload));
        assert!(!state.allows(ZoomOut));
    }

    #[test]
    fn viewport_keeps_page_zoom_separate_and_can_be_reset_while_reloading() {
        let mut page = Page::new(None);
        page.zoom = 125;
        let mut state = Availability {
            page: &page,
            phase: &Phase::Showing,
            has_session: true,
            find: &PageFind::default(),
            media: &Media::default(),
            show_downloads: false,
            viewport: false,
        };
        assert!(state.allows(Viewport));
        for command in [ZoomIn, ZoomOut, ZoomReset, ZoomMenu] {
            state.viewport = false;
            assert!(state.allows(command));
            state.viewport = true;
            assert!(!state.allows(command));
        }
        assert!(state.allows(Reload));
        assert!(state.allows(Location));
        assert!(state.allows(Find));
        state.phase = &Phase::Opening;
        state.has_session = false;
        assert!(state.allows(Viewport));
        state.viewport = false;
        assert!(!state.allows(Viewport));
    }

    #[test]
    fn zoom_commands_only_offer_changes_at_each_limit() {
        for (zoom, can_increase, can_decrease) in [(25, true, false), (500, false, true)] {
            let mut page = Page::new(None);
            page.zoom = zoom;
            let state = Availability {
                page: &page,
                phase: &Phase::Showing,
                has_session: true,
                find: &PageFind::default(),
                media: &Media::default(),
                show_downloads: false,
                viewport: false,
            };
            assert_eq!(state.allows(ZoomIn), can_increase);
            assert_eq!(state.allows(ZoomOut), can_decrease);
            assert!(state.allows(ZoomReset));
            assert!(state.allows(ZoomMenu));
        }
    }

    #[test]
    fn find_shortcuts_can_recheck_a_nonempty_query_when_the_page_changes() {
        let mut find = PageFind::default();
        let allows = |find: &PageFind, command| {
            Availability {
                page: &Page::new(None),
                phase: &Phase::Showing,
                has_session: true,
                find,
                media: &Media::default(),
                show_downloads: false,
                viewport: false,
            }
            .allows(command)
        };
        assert!(allows(&find, Next));
        assert!(!allows(&find, CloseFind));
        find.visible = true;
        assert!(allows(&find, CloseFind));
        assert!(!allows(&find, Next));
        assert!(!allows(&find, Previous));
        find.query = "new content".into();
        assert!(allows(&find, Next));
        assert!(allows(&find, Previous));
    }
}
