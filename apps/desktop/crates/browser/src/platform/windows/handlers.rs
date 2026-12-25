use super::*;
use crate::platform::keys;
use ::windows::Win32::UI::Input::KeyboardAndMouse::GetKeyState;

fn controls(b: &Browser, sender: &Events) -> WinResult<()> {
    let web = &b.web;
    let plugin = sender.plugin.is_some();
    let browsing = !plugin && !sender.is_preview();
    let mut token = 0;
    unsafe {
        if !sender.is_preview() {
            let events = sender.clone();
            b.controller.add_GotFocus(
                &FocusChangedEventHandler::create(Box::new(move |_, _| {
                    if pressed(1) || pressed(2) {
                        events.page_pressed();
                    }
                    Ok(())
                })),
                &mut token,
            )?;
        }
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
                    ) && !pressed(91)
                        && !pressed(92)
                        && let Some(command) =
                            shortcut(key, &events, pressed(17), pressed(18), pressed(16))
                    {
                        args.SetHandled(true)?;
                        events.send(Event::Key(command));
                    }
                }
                Ok(())
            })),
            &mut token,
        )?;
        let settings = web.Settings()?;
        settings.SetIsWebMessageEnabled(plugin)?;
        settings.SetAreHostObjectsAllowed(false)?;
        settings.SetAreDevToolsEnabled(browsing)?;
        settings.SetAreDefaultContextMenusEnabled(browsing)?;
        settings.SetAreDefaultScriptDialogsEnabled(browsing)?;
        settings.SetIsStatusBarEnabled(browsing)?;
        settings.SetIsZoomControlEnabled(false)?;
    }
    Ok(())
}

fn navigation(b: &Browser, sender: &Events) -> WinResult<Rc<Loading>> {
    let web = &b.web;
    let plugin = sender.plugin.is_some();
    let loading = Rc::new(Loading::default());
    if !plugin {
        gateway::observe(web, loading.clone())?;
    }
    let mut token = 0;
    unsafe {
        let events = sender.clone();
        let pending = loading.clone();
        web.add_NavigationStarting(
            &NavigationStartingEventHandler::create(Box::new(move |view, args| {
                if let Some(args) = args {
                    let url = string(|p| args.Uri(p))?;
                    if !events.allow(&url, Frame::Main) {
                        return args.SetCancel(true);
                    }
                    let mut id = 0;
                    args.NavigationId(&mut id)?;
                    if plugin {
                        pending.start(id);
                    } else {
                        pending.navigate(id, url.clone());
                    }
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
        popup::install(b, sender)?;
        let events = sender.clone();
        let pending = loading.clone();
        web.add_NavigationCompleted(
            &NavigationCompletedEventHandler::create(Box::new(move |view, args| {
                let (Some(view), Some(args)) = (view, args) else {
                    return Ok(());
                };
                let mut id = 0;
                args.NavigationId(&mut id)?;
                let status = gateway::status(&args);
                let Some(completed) = pending.complete(id, status) else {
                    return Ok(());
                };
                if completed.empty_gateway {
                    events.failed_load(Failure::Http(502), &completed.target);
                    return Ok(());
                }
                let mut success = Default::default();
                args.IsSuccess(&mut success)?;
                if !success.as_bool() {
                    let mut status = COREWEBVIEW2_WEB_ERROR_STATUS_UNKNOWN;
                    args.WebErrorStatus(&mut status)?;
                    let failure = match status {
                        COREWEBVIEW2_WEB_ERROR_STATUS_OPERATION_CANCELED if !plugin => {
                            events.send(Event::Cancelled);
                            return Ok(());
                        }
                        COREWEBVIEW2_WEB_ERROR_STATUS_VALID_PROXY_AUTHENTICATION_REQUIRED => {
                            Failure::Unauthorized
                        }
                        COREWEBVIEW2_WEB_ERROR_STATUS_CANNOT_CONNECT => Failure::Refused,
                        COREWEBVIEW2_WEB_ERROR_STATUS_REDIRECT_FAILED => Failure::Redirects,
                        COREWEBVIEW2_WEB_ERROR_STATUS_TIMEOUT => Failure::Timeout,
                        COREWEBVIEW2_WEB_ERROR_STATUS_HOST_NAME_NOT_RESOLVED => Failure::Dns,
                        COREWEBVIEW2_WEB_ERROR_STATUS_DISCONNECTED => Failure::Offline,
                        COREWEBVIEW2_WEB_ERROR_STATUS_CONNECTION_ABORTED
                        | COREWEBVIEW2_WEB_ERROR_STATUS_CONNECTION_RESET => Failure::Interrupted,
                        COREWEBVIEW2_WEB_ERROR_STATUS_SERVER_UNREACHABLE => Failure::Unreachable,
                        COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_IS_INVALID
                        | COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_REVOKED
                        | COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_EXPIRED
                        | COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_COMMON_NAME_IS_INCORRECT => {
                            Failure::Certificate
                        }
                        _ => Failure::Network,
                    };
                    events.failed_load(failure, &completed.target);
                    return Ok(());
                }
                if plugin {
                    if !events.allow(&string(|p| view.Source(p))?, Frame::Response) {
                        events.send(Event::Failed(Failure::Network));
                        return Ok(());
                    }
                    let Some(status) = status else {
                        events.send(Event::Failed(Failure::Network));
                        return Ok(());
                    };
                    if status >= 400 {
                        events.send(Event::Failed(if status == 401 {
                            Failure::Unauthorized
                        } else {
                            Failure::Http(status as u16)
                        }));
                        return Ok(());
                    }
                }
                snapshot(&view, &events, false, None)
            })),
            &mut token,
        )?;
        let events = sender.clone();
        let pending = loading.clone();
        web.add_DocumentTitleChanged(
            &DocumentTitleChangedEventHandler::create(Box::new(move |view, _| {
                if let Some(view) = view {
                    snapshot(&view, &events, pending.active(), None)?;
                }
                Ok(())
            })),
            &mut token,
        )?;
        let events = sender.clone();
        let history_loading = loading.clone();
        web.add_HistoryChanged(
            &HistoryChangedEventHandler::create(Box::new(move |view, _| {
                if let Some(view) = view {
                    snapshot(&view, &events, history_loading.active(), None)?;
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
    }
    Ok(loading)
}

pub(super) fn install(b: &Browser, config: &Config, sender: &Events) -> WinResult<()> {
    controls(b, sender)?;
    let web = &b.web;
    let mut token = 0;
    unsafe {
        match config {
            Config::Preview(_) => preview::install(b, sender)?,
            Config::Plugin {
                launch,
                pane_id,
                dark,
            } => {
                navigation(b, sender)?;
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
                    &HSTRING::from(launch.install_script(pane_id, *dark, "codevisorApp", "")),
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
                links::install(web, sender.clone())?;
                let loading = navigation(b, sender)?;
                download::install(web, sender, loading)?;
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

pub(super) fn pressed(vk: i32) -> bool {
    unsafe { GetKeyState(vk) < 0 }
}

fn shortcut(
    key: u32,
    events: &Events,
    control: bool,
    alt: bool,
    shift: bool,
) -> Option<keys::Shortcut> {
    let name = match key {
        27 => "escape",
        37 => "left",
        38 => "up",
        39 => "right",
        40 => "down",
        96 => "0",
        114 => "f3",
        116 => "f5",
        122 => "f11",
        123 => "f12",
        187 | 107 => "=",
        189 | 109 => "-",
        188 => ",",
        219 => "[",
        221 => "]",
        48..=57 | 65..=90 => &char::from_u32(key)?.to_ascii_lowercase().to_string(),
        _ => return None,
    };
    if events.is_preview() {
        keys::preview_shortcut(name, control, alt, shift)
    } else {
        keys::shortcut(name, control, alt, shift, events.plugin.is_some())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use ::windows::Win32::UI::Input::KeyboardAndMouse::{VK_ESCAPE, VK_F, VK_F12, VK_M, VK_S};

    #[test]
    fn windows_preview_keys_reach_the_desktop_instead_of_browser_controls() {
        let (sender, _receiver) = async_channel::unbounded();
        let events = Events::new(sender, &Config::Preview(crate::platform::Preview::Html));
        for (vk, control, shift, key) in [
            (VK_M, true, true, "m"),
            (VK_F, true, false, "f"),
            (VK_S, true, false, "s"),
            (VK_ESCAPE, false, false, "escape"),
        ] {
            let Some(keys::Shortcut::Desktop(stroke)) =
                shortcut(vk.0.into(), &events, control, false, shift)
            else {
                panic!("missing preview shortcut for {key}");
            };
            assert_eq!(stroke.key, key);
            assert_eq!(stroke.modifiers.control, control);
            assert_eq!(stroke.modifiers.shift, shift);
        }
        assert!(shortcut(VK_F12.0.into(), &events, false, false, false).is_none());
    }
}
