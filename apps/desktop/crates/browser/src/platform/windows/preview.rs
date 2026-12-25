mod navigation;

use super::*;
use ::windows::{Win32::Foundation::E_ACCESSDENIED, core::w};

#[derive(Clone, Copy, PartialEq)]
enum Phase {
    Starting,
    Ready,
    Failed,
}

pub(super) struct Session {
    controller: Weak<Controller>,
    events: Events,
    phase: Cell<Phase>,
    loading: Loading,
}

impl WebView {
    pub(crate) fn preview_query(
        &self,
        query: crate::platform::PreviewQuery<'_>,
        sender: futures::channel::oneshot::Sender<String>,
    ) {
        let Some(browser) = self.inner.get() else {
            return;
        };
        let Some(script) = query.script(&self.events) else {
            return;
        };
        let reply = ExecuteScriptCompletedHandler::create(Box::new(move |status, data| {
            if status.is_ok()
                && let Ok(value) = serde_json::from_str::<String>(&data)
            {
                let _ = sender.send(value);
            }
            Ok(())
        }));
        unsafe {
            let _ = browser
                .web
                .ExecuteScript(&HSTRING::from(script.as_ref()), &reply);
        }
    }

    pub fn load_preview(&self, document: &str) -> Result<()> {
        anyhow::ensure!(
            self.events.accepts_document(document),
            "Invalid preview document"
        );
        let browser = self
            .inner
            .get()
            .context("WebView2 controller is starting")?;
        let session = browser.preview.get().context("Missing HTML preview")?;
        anyhow::ensure!(
            session.phase.get() == Phase::Ready,
            "HTML preview is not ready"
        );
        anyhow::ensure!(!document.contains('\0'), "Invalid HTML preview document");

        session.loading.cancel();
        unsafe { browser.web.NavigateToString(&HSTRING::from(document)) }
            .inspect_err(|_| self.events.send(Event::Failed(Failure::Unavailable)))
            .context("WebView2 could not load the HTML preview")
    }
}

pub(super) fn configure(options: &CoreWebView2EnvironmentOptions) {
    unsafe {
        options.set_additional_browser_arguments(
            r#"--no-proxy-server --disable-background-networking --dns-prefetch-disable --host-resolver-rules="MAP * ~NOTFOUND""#.into(),
        );
    }
}

pub(super) fn install(browser: &Browser, events: &Events) -> WinResult<()> {
    let web = browser.web.cast::<ICoreWebView2_25>()?;
    unsafe {
        let mut private = Default::default();
        web.Profile()?.IsInPrivateModeEnabled(&mut private)?;
        if !private.as_bool() {
            return Err(E_ACCESSDENIED.into());
        }
        browser
            .controller
            .cast::<ICoreWebView2Controller4>()?
            .SetAllowExternalDrop(false)?;
        let settings = web.Settings()?.cast::<ICoreWebView2Settings6>()?;
        settings.SetIsScriptEnabled(false)?;
        settings.SetIsBuiltInErrorPageEnabled(false)?;
        settings.SetAreBrowserAcceleratorKeysEnabled(false)?;
        settings.SetIsPasswordAutosaveEnabled(false)?;
        settings.SetIsGeneralAutofillEnabled(false)?;
        settings.SetIsSwipeNavigationEnabled(false)?;
        settings.SetIsPinchZoomEnabled(false)?;
    }

    let session = Rc::new(Session {
        controller: Rc::downgrade(&browser.controller),
        events: events.clone(),
        phase: Cell::new(Phase::Starting),
        loading: Loading::default(),
    });
    session.block_requests(&web)?;
    session.block_dialogs(&web)?;
    session.observe_navigation(&web)?;
    browser
        .preview
        .set(session)
        .map_err(|_| ::windows::core::Error::from(E_UNEXPECTED))
}

impl Session {
    fn block_requests(self: &Rc<Self>, web: &ICoreWebView2_25) -> WinResult<()> {
        let mut token = 0;
        unsafe {
            let denied = web.Environment()?.CreateWebResourceResponse(
                None,
                403,
                w!("Forbidden"),
                w!("Content-Length: 0\r\nCache-Control: no-store"),
            )?;
            web.add_WebResourceRequested(
                &WebResourceRequestedEventHandler::create(self.guard(
                    move |_, args: &ICoreWebView2WebResourceRequestedEventArgs| {
                        args.SetResponse(&denied)
                    },
                )),
                &mut token,
            )?;
            web.AddWebResourceRequestedFilterWithRequestSourceKinds(
                w!("*"),
                COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL,
                COREWEBVIEW2_WEB_RESOURCE_REQUEST_SOURCE_KINDS_ALL,
            )?;
            web.add_BasicAuthenticationRequested(
                &BasicAuthenticationRequestedEventHandler::create(self.guard(
                    |_, args: &ICoreWebView2BasicAuthenticationRequestedEventArgs| {
                        args.SetCancel(true)
                    },
                )),
                &mut token,
            )?;
            web.add_ClientCertificateRequested(
                &ClientCertificateRequestedEventHandler::create(self.guard(
                    |_, args: &ICoreWebView2ClientCertificateRequestedEventArgs| {
                        args.SetCancel(true)?;
                        args.SetHandled(true)
                    },
                )),
                &mut token,
            )?;
            web.add_ServerCertificateErrorDetected(
                &ServerCertificateErrorDetectedEventHandler::create(self.guard(
                    |_, args: &ICoreWebView2ServerCertificateErrorDetectedEventArgs| {
                        args.SetAction(COREWEBVIEW2_SERVER_CERTIFICATE_ERROR_ACTION_CANCEL)
                    },
                )),
                &mut token,
            )?;
            web.add_LaunchingExternalUriScheme(
                &LaunchingExternalUriSchemeEventHandler::create(self.guard(
                    |_, args: &ICoreWebView2LaunchingExternalUriSchemeEventArgs| {
                        args.SetCancel(true)
                    },
                )),
                &mut token,
            )
        }
    }

    fn block_dialogs(self: &Rc<Self>, web: &ICoreWebView2_25) -> WinResult<()> {
        let mut token = 0;
        unsafe {
            web.add_PermissionRequested(
                &PermissionRequestedEventHandler::create(self.guard(
                    |_, args: &ICoreWebView2PermissionRequestedEventArgs| {
                        args.SetState(COREWEBVIEW2_PERMISSION_STATE_DENY)?;
                        args.cast::<ICoreWebView2PermissionRequestedEventArgs3>()?
                            .SetSavesInProfile(false)
                    },
                )),
                &mut token,
            )?;
            web.add_NewWindowRequested(
                &NewWindowRequestedEventHandler::create(self.guard(
                    |_, args: &ICoreWebView2NewWindowRequestedEventArgs| args.SetHandled(true),
                )),
                &mut token,
            )?;
            web.add_DownloadStarting(
                &DownloadStartingEventHandler::create(self.guard(
                    |_, args: &ICoreWebView2DownloadStartingEventArgs| {
                        args.SetCancel(true)?;
                        args.SetHandled(true)
                    },
                )),
                &mut token,
            )?;
            web.add_SaveAsUIShowing(
                &SaveAsUIShowingEventHandler::create(self.guard(
                    |_, args: &ICoreWebView2SaveAsUIShowingEventArgs| {
                        args.SetCancel(true)?;
                        args.SetSuppressDefaultDialog(true)
                    },
                )),
                &mut token,
            )
        }
    }

    pub(super) fn start(self: &Rc<Self>, web: &ICoreWebView2) -> WinResult<()> {
        let mut token = 0;
        unsafe {
            web.add_ProcessFailed(
                &ProcessFailedEventHandler::create(self.guard(
                    |session, args: &ICoreWebView2ProcessFailedEventArgs| {
                        let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED;
                        args.ProcessFailedKind(&mut kind)?;
                        if matches!(
                            kind,
                            COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED
                                | COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED
                                | COREWEBVIEW2_PROCESS_FAILED_KIND_FRAME_RENDER_PROCESS_EXITED
                        ) {
                            session.fail(Failure::Terminated);
                        }
                        Ok(())
                    },
                )),
                &mut token,
            )?;
        }
        let session = Rc::downgrade(self);
        let done =
            CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |status, _| {
                if let Some(session) = session.upgrade()
                    && session.controller.upgrade().is_some()
                    && session.phase.get() == Phase::Starting
                {
                    if status.is_ok() {
                        session.phase.set(Phase::Ready);
                        session.events.send(Event::Ready);
                    } else {
                        session.fail(Failure::Unavailable);
                    }
                }
                Ok(())
            }));
        unsafe {
            web.CallDevToolsProtocolMethod(
                w!("Page.setInterceptFileChooserDialog"),
                w!(r#"{"enabled":true,"cancel":true}"#),
                &done,
            )
        }
    }

    fn guard<T: Interface + 'static>(
        self: &Rc<Self>,
        callback: impl Fn(&Self, &T) -> WinResult<()> + 'static,
    ) -> EventClosure<Option<ICoreWebView2>, Option<T>> {
        let session = self.clone();
        Box::new(move |_, args| {
            args.as_ref()
                .ok_or_else(|| ::windows::core::Error::from(E_POINTER))
                .and_then(|args| callback(&session, args))
                .inspect_err(|_| session.fail(Failure::Unavailable))
        })
    }

    fn fail(&self, failure: Failure) {
        if self.phase.replace(Phase::Failed) != Phase::Failed
            && let Some(controller) = self.controller.upgrade()
        {
            unsafe {
                let _ = controller.Close();
            }
            self.events.send(Event::Failed(failure));
        }
    }
}
