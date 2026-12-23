use super::*;
use crate::commands::Command;
use ::windows::Win32::UI::Input::KeyboardAndMouse::GetKeyState;

pub(super) fn install(b: &Browser, config: &Config, sender: &Events) -> WinResult<()> {
    let web = &b.web;
    let plugin = sender.plugin.is_some();
    let mut token = 0;
    let loading = Rc::new(Cell::new(true));
    unsafe {
        let settings = web.Settings()?;
        settings.SetIsWebMessageEnabled(plugin)?;
        settings.SetAreHostObjectsAllowed(false)?;
        settings.SetAreDevToolsEnabled(!plugin)?;
        settings.SetAreDefaultContextMenusEnabled(!plugin)?;
        settings.SetAreDefaultScriptDialogsEnabled(!plugin)?;
        settings.SetIsStatusBarEnabled(!plugin)?;
        settings.SetIsZoomControlEnabled(false)?;
        let events = sender.clone();
        let pending = loading.clone();
        web.add_NavigationStarting(
            &NavigationStartingEventHandler::create(Box::new(move |view, args| {
                if let Some(args) = args {
                    let url = string(|p| args.Uri(p))?;
                    if !events.allow(&url, Frame::Main) {
                        return args.SetCancel(true);
                    }
                    pending.set(true);
                    if let Some(view) = view {
                        snapshot(&view, &events, true, Some(url))?;
                    }
                }
                Ok(())
            })),
            &mut token,
        )?;
        let events = sender.clone();
        web.add_FrameNavigationStarting(
            &NavigationStartingEventHandler::create(Box::new(move |_, args| {
                if let Some(args) = args {
                    args.SetCancel(!events.allow(&string(|p| args.Uri(p))?, Frame::Child))?;
                }
                Ok(())
            })),
            &mut token,
        )?;
        let events = sender.clone();
        web.add_NewWindowRequested(
            &NewWindowRequestedEventHandler::create(Box::new(move |_, args| {
                if let Some(args) = args {
                    args.SetHandled(true)?;
                    events.allow(&string(|p| args.Uri(p))?, Frame::Popup);
                }
                Ok(())
            })),
            &mut token,
        )?;
        let events = sender.clone();
        let pending = loading.clone();
        web.add_NavigationCompleted(
            &NavigationCompletedEventHandler::create(Box::new(move |view, args| {
                let (Some(view), Some(args)) = (view, args) else {
                    return Ok(());
                };
                let mut success = Default::default();
                args.IsSuccess(&mut success)?;
                if !success.as_bool() {
                    let mut status = COREWEBVIEW2_WEB_ERROR_STATUS_UNKNOWN;
                    args.WebErrorStatus(&mut status)?;
                    let failure = match status {
                        COREWEBVIEW2_WEB_ERROR_STATUS_OPERATION_CANCELED => return Ok(()),
                        COREWEBVIEW2_WEB_ERROR_STATUS_VALID_PROXY_AUTHENTICATION_REQUIRED => {
                            Failure::Unauthorized
                        }
                        COREWEBVIEW2_WEB_ERROR_STATUS_CANNOT_CONNECT => Failure::Refused,
                        COREWEBVIEW2_WEB_ERROR_STATUS_REDIRECT_FAILED => Failure::Redirects,
                        COREWEBVIEW2_WEB_ERROR_STATUS_TIMEOUT => Failure::Timeout,
                        COREWEBVIEW2_WEB_ERROR_STATUS_HOST_NAME_NOT_RESOLVED => Failure::Dns,
                        COREWEBVIEW2_WEB_ERROR_STATUS_DISCONNECTED => Failure::Offline,
                        COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_IS_INVALID
                        | COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_EXPIRED
                        | COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_COMMON_NAME_IS_INCORRECT => {
                            Failure::Certificate
                        }
                        _ => Failure::Network,
                    };
                    events.send(Event::Failed(failure));
                    return Ok(());
                }
                if plugin {
                    if !events.allow(&string(|p| view.Source(p))?, Frame::Response) {
                        events.send(Event::Failed(Failure::Network));
                        return Ok(());
                    }
                    let mut status = 0;
                    args.cast::<ICoreWebView2NavigationCompletedEventArgs2>()?
                        .HttpStatusCode(&mut status)?;
                    if status >= 400 {
                        events.send(Event::Failed(if status == 401 {
                            Failure::Unauthorized
                        } else {
                            Failure::Http(status as u16)
                        }));
                        return Ok(());
                    }
                }
                pending.set(false);
                snapshot(&view, &events, false, None)
            })),
            &mut token,
        )?;
        let events = sender.clone();
        let pending = loading.clone();
        web.add_DocumentTitleChanged(
            &DocumentTitleChangedEventHandler::create(Box::new(move |view, _| {
                if let Some(view) = view {
                    snapshot(&view, &events, pending.get(), None)?;
                }
                Ok(())
            })),
            &mut token,
        )?;
        let events = sender.clone();
        web.add_HistoryChanged(
            &HistoryChangedEventHandler::create(Box::new(move |view, _| {
                if let Some(view) = view {
                    snapshot(&view, &events, loading.get(), None)?;
                }
                Ok(())
            })),
            &mut token,
        )?;
        let events = sender.clone();
        web.add_ProcessFailed(
            &ProcessFailedEventHandler::create(Box::new(move |_, args| {
                if let Some(args) = args {
                    let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED;
                    args.ProcessFailedKind(&mut kind)?;
                    if matches!(
                        kind,
                        COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED
                            | COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED
                    ) {
                        events.send(Event::Failed(Failure::Terminated));
                    }
                }
                Ok(())
            })),
            &mut token,
        )?;
        web.add_PermissionRequested(
            &PermissionRequestedEventHandler::create(Box::new(|_, args| {
                if let Some(args) = args {
                    args.SetState(COREWEBVIEW2_PERMISSION_STATE_DENY)?;
                }
                Ok(())
            })),
            &mut token,
        )?;
        match config {
            Config::Plugin {
                launch,
                pane_id,
                dark,
            } => {
                web.cast::<ICoreWebView2_4>()?.add_DownloadStarting(
                    &DownloadStartingEventHandler::create(Box::new(|_, args| {
                        if let Some(args) = args {
                            args.SetCancel(true)?;
                        }
                        Ok(())
                    })),
                    &mut token,
                )?;
                let events = sender.clone();
                web.add_WebMessageReceived(
                    &WebMessageReceivedEventHandler::create(Box::new(move |_, args| {
                        if let Some(args) = args {
                            events.message(
                                &string(|p| args.Source(p))?,
                                &string(|p| args.TryGetWebMessageAsString(p))?,
                            );
                        }
                        Ok(())
                    })),
                    &mut token,
                )?;
                let events = sender.clone();
                web.AddScriptToExecuteOnDocumentCreated(
                    &HSTRING::from(launch.install_script(pane_id, *dark, "codevisorApp")),
                    &AddScriptToExecuteOnDocumentCreatedCompletedHandler::create(Box::new(
                        move |status, _| {
                            events.send(if status.is_ok() {
                                Event::Ready
                            } else {
                                Event::Failed(Failure::Unavailable)
                            });
                            Ok(())
                        },
                    )),
                )?;
            }
            Config::Browser(proxy) => {
                let proxy = proxy.clone();
                web.cast::<ICoreWebView2_10>()?
                    .add_BasicAuthenticationRequested(
                        &BasicAuthenticationRequestedEventHandler::create(Box::new(
                            move |_, args| {
                                if let Some(args) = args {
                                    let uri = string(|p| args.Uri(p))?;
                                    let challenge = string(|p| args.Challenge(p))?;
                                    if Url::parse(&uri).is_ok_and(|u| {
                                        u.origin() == proxy.base.origin() && u.path() == "/"
                                    }) && challenge
                                        .eq_ignore_ascii_case("Basic realm=\"Codevisor browser\"")
                                    {
                                        let response = args.Response()?;
                                        response.SetUserName(&HSTRING::from(&proxy.username))?;
                                        response.SetPassword(&HSTRING::from(&proxy.password))?;
                                    }
                                }
                                Ok(())
                            },
                        )),
                        &mut token,
                    )?;
                let events = sender.clone();
                b.controller.add_AcceleratorKeyPressed(
                    &AcceleratorKeyPressedEventHandler::create(Box::new(move |_, args| {
                        if let Some(args) = args {
                            let mut kind = COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN;
                            args.KeyEventKind(&mut kind)?;
                            let mut key = 0;
                            args.VirtualKey(&mut key)?;
                            if matches!(
                                kind,
                                COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN
                                    | COREWEBVIEW2_KEY_EVENT_KIND_SYSTEM_KEY_DOWN
                            ) && let Some(command) = shortcut(key)
                            {
                                args.SetHandled(true)?;
                                events.send(Event::Key(command));
                            }
                        }
                        Ok(())
                    })),
                    &mut token,
                )?;
                sender.send(Event::Ready);
            }
        }
    }
    Ok(())
}

fn snapshot(
    view: &ICoreWebView2,
    events: &Events,
    loading: bool,
    url: Option<String>,
) -> WinResult<()> {
    unsafe {
        let mut back = Default::default();
        let mut forward = Default::default();
        view.CanGoBack(&mut back)?;
        view.CanGoForward(&mut forward)?;
        events.state(Snapshot {
            url: url.unwrap_or(string(|p| view.Source(p))?),
            title: string(|p| view.DocumentTitle(p))?,
            loading,
            back: back.as_bool(),
            forward: forward.as_bool(),
        });
    }
    Ok(())
}

fn shortcut(key: u32) -> Option<Command> {
    let pressed = |vk| unsafe { GetKeyState(vk) < 0 };
    match (pressed(17), pressed(18), key) {
        (true, false, 76) => Some(Command::Location),
        (true, false, 70) => Some(Command::Find),
        (true, false, 71) => Some(if pressed(16) {
            Command::Previous
        } else {
            Command::Next
        }),
        (true, false, 82) => Some(if pressed(16) {
            Command::HardReload
        } else {
            Command::Reload
        }),
        (true, false, 187 | 107) => Some(Command::ZoomIn),
        (true, false, 189 | 109) => Some(Command::ZoomOut),
        (true, false, 48) => Some(Command::ZoomReset),
        (false, true, 37) => Some(Command::Back),
        (false, true, 39) => Some(Command::Forward),
        _ => None,
    }
}
