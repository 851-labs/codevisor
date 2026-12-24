use super::*;
use crate::platform::PopupRequest;
use ::windows::Win32::UI::WindowsAndMessaging::HWND_MESSAGE;
use handlers::pressed;
use std::cell::RefCell;

type Slot = Cell<Option<Pending>>;

enum Pending {
    Creating {
        opener: Events,
        url: String,
        request: Box<PopupRequest>,
        window: NewWindow,
    },
    Waiting(WebView),
}

#[derive(Default)]
pub(super) struct Popups {
    pending: RefCell<Vec<Weak<Slot>>>,
}

struct NewWindow {
    args: ICoreWebView2NewWindowRequestedEventArgs,
    deferral: Option<ICoreWebView2Deferral>,
}

pub(super) fn install(browser: &Browser, sender: &Events) -> WinResult<()> {
    let opener = Rc::downgrade(&browser.controller);
    let events = sender.clone();
    let open = NewWindowRequestedEventHandler::create(Box::new(move |web, args| {
        let Some(args) = args else { return Ok(()) };
        unsafe { args.SetHandled(true)? };
        let Some(opener) = opener.upgrade() else {
            return Ok(());
        };
        open_window(&opener, &events, web, args)
    }));
    let opener = Rc::downgrade(&browser.controller);
    let events = sender.clone();
    let close = WindowCloseRequestedEventHandler::create(Box::new(move |_, _| {
        events.closed_by_page();
        if let Some(opener) = opener.upgrade() {
            opener.popups.cancel();
        }
        Ok(())
    }));
    let mut token = 0;
    unsafe {
        browser.web.add_NewWindowRequested(&open, &mut token)?;
        browser.web.add_WindowCloseRequested(&close, &mut token)
    }
}

fn open_window(
    controller: &Controller,
    events: &Events,
    web: Option<ICoreWebView2>,
    args: ICoreWebView2NewWindowRequestedEventArgs,
) -> WinResult<()> {
    let url = string(|out| unsafe { args.Uri(out) })?;
    let frame = Frame::popup(pressed(17) || pressed(4), pressed(16), pressed(18));
    let mut parent = HWND::default();
    unsafe { controller.ParentWindow(&mut parent)? };
    let Some(request) = request(events, &url, frame, parent) else {
        return Ok(());
    };
    let Some(web) = web else { return Ok(()) };
    let env = unsafe { web.cast::<ICoreWebView2_2>()?.Environment()? }
        .cast::<ICoreWebView2Environment10>()?;
    let options = profile_options(&env, &web)?;
    let pending = controller.popups.track(Pending::Creating {
        opener: events.clone(),
        url,
        request: Box::new(request),
        window: NewWindow::defer(args)?,
    });
    let callback = pending.clone();
    Browser::create(&env, HWND_MESSAGE, &options, move |result| {
        controller_created(callback, result);
    })
    .inspect_err(|_| {
        drop(pending.take());
    })
}

fn request(events: &Events, url: &str, frame: Frame, parent: HWND) -> Option<PopupRequest> {
    if !parent.is_invalid() && parent != HWND_MESSAGE {
        return events.begin_popup(url, frame);
    }
    if events.allow_popup(url) {
        events.allow(url, frame);
    }
    None
}

fn controller_created(pending: Rc<Slot>, result: WinResult<Browser>) {
    let Some(Pending::Creating {
        opener,
        url,
        request,
        window,
    }) = pending.take()
    else {
        return;
    };
    if let Ok(browser) = result
        && opener.allow_popup(&url)
    {
        let _ = window.adopt(*request, browser, pending);
    }
}

fn take_child(pending: &Slot) -> Result<WebView> {
    let Some(Pending::Waiting(view)) = pending.take() else {
        anyhow::bail!("Popup cancelled");
    };
    Ok(view)
}

impl Popups {
    fn track(&self, state: Pending) -> Rc<Slot> {
        let pending = Rc::new(Cell::new(Some(state)));
        let mut requests = self.pending.borrow_mut();
        requests.retain(|request| request.strong_count() != 0);
        requests.push(Rc::downgrade(&pending));
        pending
    }

    pub(super) fn cancel(&self) {
        for request in self.pending.take() {
            if let Some(pending) = request.upgrade() {
                drop(pending.take());
            }
        }
    }
}

fn profile_options(
    env: &ICoreWebView2Environment10,
    opener: &ICoreWebView2,
) -> WinResult<ICoreWebView2ControllerOptions> {
    unsafe {
        let profile = opener.cast::<ICoreWebView2_13>()?.Profile()?;
        let name = string(|out| profile.ProfileName(out))?;
        let mut private = Default::default();
        profile.IsInPrivateModeEnabled(&mut private)?;
        let options = env.CreateCoreWebView2ControllerOptions()?;
        options.SetProfileName(&HSTRING::from(name))?;
        options.SetIsInPrivateModeEnabled(private.as_bool())?;
        Ok(options)
    }
}

impl NewWindow {
    fn defer(args: ICoreWebView2NewWindowRequestedEventArgs) -> WinResult<Self> {
        let deferral = unsafe { args.GetDeferral()? };
        Ok(Self {
            args,
            deferral: Some(deferral),
        })
    }

    fn adopt(
        mut self,
        request: PopupRequest,
        browser: Browser,
        pending: Rc<Slot>,
    ) -> WinResult<()> {
        let events = request.events();
        handlers::install(&browser, &Config::Browser(request.proxy().clone()), &events)?;
        unsafe { self.args.SetNewWindow(&browser.web)? };
        self.complete()?;

        let view = WebView {
            inner: Rc::new(OnceCell::from(browser)),
            events,
        };
        pending.set(Some(Pending::Waiting(view)));
        request.submit(move |window, cx| {
            let view = take_child(&pending)?;
            view.reparent(window, cx)?;
            Ok(view)
        });
        Ok(())
    }

    fn complete(&mut self) -> WinResult<()> {
        if let Some(deferral) = self.deferral.take() {
            unsafe { deferral.Complete()? };
        }
        Ok(())
    }
}

impl Drop for NewWindow {
    fn drop(&mut self) {
        let _ = self.complete();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{BrowserLinkDestination, BrowserRoute, cookies::Profiles, navigation::Proxy};

    #[test]
    fn parked_controllers_only_route_public_links_with_the_requested_placement() {
        let mut profiles = Profiles::default();
        let proxy = Proxy {
            profile: "machine".into(),
            base: Url::parse("https://machine.test/").unwrap(),
            web: None,
            username: String::new(),
            password: String::new(),
        };
        let (sender, receiver) = async_channel::unbounded();
        let mut events = Events::new(sender, &Config::Browser(proxy.clone()));
        let profile = profiles.get(&proxy.profile);
        events.enable_popups(Rc::new(proxy), profile);
        let frame = Frame::popup(true, false, true);
        assert!(events.begin_popup("about:blank", frame).is_some());
        for url in [
            "about:blank",
            "https://site.test/?code=private",
            "https://site.test/page",
        ] {
            assert!(request(&events, url, frame, HWND_MESSAGE).is_none());
        }
        assert!(matches!(
            receiver.try_recv(),
            Ok(Event::Route(BrowserRoute::OpenLink {
                url, destination: BrowserLinkDestination::SplitRight,
            })) if url == "https://site.test/page"
        ));
        assert!(receiver.is_empty());
    }

    fn waiting(popups: &Popups) -> (Rc<Slot>, async_channel::Receiver<Event>) {
        let (sender, receiver) = async_channel::unbounded();
        let view = WebView {
            inner: Rc::default(),
            events: Events {
                sender,
                plugin: None,
                password: None,
                preview: false,
                popup: None,
            },
        };
        (popups.track(Pending::Waiting(view)), receiver)
    }

    #[test]
    fn cancelling_either_owner_releases_only_unattached_children() {
        let popups = Popups::default();
        let (discarded, first) = waiting(&popups);
        let (pending, second) = waiting(&popups);
        let (attached, third) = waiting(&popups);
        let view = take_child(&attached).unwrap();
        drop(discarded);
        assert!(first.is_closed());
        assert!(!second.is_closed());

        popups.cancel();
        assert!(second.is_closed());
        assert!(take_child(&pending).is_err());
        assert!(!third.is_closed());
        drop(view);
        assert!(third.is_closed());
    }
}
