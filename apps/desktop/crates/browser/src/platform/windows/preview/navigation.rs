use super::*;

impl Session {
    pub(super) fn observe_navigation(self: &Rc<Self>, web: &ICoreWebView2) -> WinResult<()> {
        let mut token = 0;
        unsafe {
            web.add_FrameNavigationStarting(
                &NavigationStartingEventHandler::create(self.guard(
                    |_, args: &ICoreWebView2NavigationStartingEventArgs| args.SetCancel(true),
                )),
                &mut token,
            )?;
            web.add_NavigationStarting(
                &NavigationStartingEventHandler::create(self.guard(Self::starting)),
                &mut token,
            )?;
            web.add_NavigationCompleted(
                &NavigationCompletedEventHandler::create(self.guard(Self::completed)),
                &mut token,
            )
        }
    }

    fn starting(&self, args: &ICoreWebView2NavigationStartingEventArgs) -> WinResult<()> {
        unsafe {
            let mut id = 0;
            args.NavigationId(&mut id)?;
            let uri = string(|p| args.Uri(p)).ok();
            if !self.begin_page(id, uri.as_deref()) {
                args.SetCancel(true)?;
                let mut user = Default::default();
                let mut redirected = Default::default();
                if let Some(uri) = uri.as_deref()
                    && args.IsUserInitiated(&mut user).is_ok()
                    && user.as_bool()
                    && args.IsRedirected(&mut redirected).is_ok()
                    && !redirected.as_bool()
                {
                    self.events.preview_link(uri);
                }
            }
            Ok(())
        }
    }

    fn begin_page(&self, id: u64, uri: Option<&str>) -> bool {
        if !uri.is_some_and(|url| self.events.allow(url, Frame::Main)) {
            self.loading.finish(id);
            return false;
        }
        self.loading.start(id);
        true
    }

    fn completed(&self, args: &ICoreWebView2NavigationCompletedEventArgs) -> WinResult<()> {
        unsafe {
            let mut id = 0;
            args.NavigationId(&mut id)?;
            let mut success = Default::default();
            args.IsSuccess(&mut success)?;
            let error = if success.as_bool() {
                None
            } else {
                let mut status = COREWEBVIEW2_WEB_ERROR_STATUS_UNKNOWN;
                args.WebErrorStatus(&mut status)?;
                Some(status)
            };
            self.finish_page(id, error);
            Ok(())
        }
    }

    fn finish_page(&self, id: u64, error: Option<COREWEBVIEW2_WEB_ERROR_STATUS>) {
        if !self.loading.finish(id) {
            return;
        }
        match error {
            None => self.events.preview_loaded(),
            Some(COREWEBVIEW2_WEB_ERROR_STATUS_OPERATION_CANCELED) => {}
            Some(_) => self.events.send(Event::Failed(Failure::Unavailable)),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn preview() -> (Session, async_channel::Receiver<Event>) {
        let (sender, receiver) = async_channel::unbounded();
        let session = Session {
            controller: Weak::new(),
            events: Events::new(sender, &Config::Preview(crate::platform::Preview::Html)),
            phase: Cell::new(Phase::Ready),
            loading: Loading::default(),
        };
        (session, receiver)
    }

    #[test]
    fn only_a_genuine_failure_of_the_current_document_reaches_the_host() {
        let (session, receiver) = preview();
        let failed = Some(COREWEBVIEW2_WEB_ERROR_STATUS_UNEXPECTED_ERROR);
        assert!(session.begin_page(1, Some("about:blank")));
        session.loading.cancel();
        session.finish_page(1, failed);
        assert!(session.begin_page(2, Some("about:blank")));
        session.finish_page(2, Some(COREWEBVIEW2_WEB_ERROR_STATUS_OPERATION_CANCELED));
        assert!(session.begin_page(3, Some("about:blank#section")));
        session.finish_page(3, None);
        assert!(matches!(
            receiver.try_recv(),
            Ok(Event::PreviewLoaded(crate::platform::Preview::Html))
        ));
        assert!(receiver.is_empty());

        assert!(session.begin_page(4, Some("about:blank")));
        session.finish_page(4, failed);
        assert!(matches!(
            receiver.try_recv(),
            Ok(Event::Failed(Failure::Unavailable))
        ));
        assert!(receiver.is_empty());
    }

    #[test]
    fn denied_navigations_cannot_replace_or_fail_the_active_page() {
        let (session, receiver) = preview();
        let failed = Some(COREWEBVIEW2_WEB_ERROR_STATUS_UNEXPECTED_ERROR);
        assert!(session.begin_page(1, Some("about:blank")));
        for (id, uri) in [
            (2, Some("about:srcdoc")),
            (3, Some("https://site.test")),
            (4, Some("file:///private.html")),
            (5, None),
        ] {
            assert!(!session.begin_page(id, uri));
            session.finish_page(id, failed);
        }
        assert!(receiver.is_empty());
        session.finish_page(1, failed);
        assert!(matches!(
            receiver.try_recv(),
            Ok(Event::Failed(Failure::Unavailable))
        ));
    }
}
