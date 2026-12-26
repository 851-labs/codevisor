mod presentation;
pub(super) mod quit;
mod transitions;

use anyhow::{Context, Result, bail, ensure};
use async_channel::{Sender, unbounded};
use gpui::{AnyWindowHandle, App, AsyncApp, Window};
use objc2::{
    DefinedClass, MainThreadMarker, MainThreadOnly, define_class, msg_send, rc::Retained, sel,
};
use objc2_app_kit::{
    NSApplication, NSApplicationActivationPolicy, NSApplicationDidBecomeActiveNotification, NSView,
    NSWindow, NSWindowDidBecomeKeyNotification, NSWindowDidChangeOcclusionStateNotification,
    NSWindowDidDeminiaturizeNotification, NSWindowDidEnterFullScreenNotification,
    NSWindowDidExitFullScreenNotification, NSWindowDidMiniaturizeNotification,
    NSWindowWillCloseNotification, NSWindowWillEnterFullScreenNotification,
    NSWindowWillExitFullScreenNotification,
};
use objc2_foundation::{
    NSNotification, NSNotificationCenter, NSNotificationName, NSObject, NSObjectProtocol,
};
use presentation::{WindowState, set_policy};
use raw_window_handle::{HasWindowHandle, RawWindowHandle};
use transitions::{Step, Transition, Transitions};

#[must_use]
pub struct MainWindow(Windows);

impl gpui::Global for MainWindow {}

impl MainWindow {
    pub fn new(window: &Window, cx: &mut App) -> Result<Self> {
        let mtm = MainThreadMarker::new().context("Register the main window on the main thread")?;
        let native = native_window(window)?;
        let app = NSApplication::sharedApplication(mtm);
        Ok(Self(Windows::start(
            cx,
            app,
            Some((window.window_handle(), &native)),
        )))
    }

    pub fn hide(&self, window: &Window) -> Result<()> {
        self.0.hide(window)
    }

    pub fn show(&self, window: &Window) -> Result<()> {
        self.0.show(window)
    }
}

pub(super) struct Windows {
    observer: Retained<Observer>,
    main: Option<AnyWindowHandle>,
}

struct Installed;

impl gpui::Global for Installed {}

enum Event {
    Show(AnyWindowHandle),
    Hide(AnyWindowHandle),
    Refresh,
    Closing(usize),
    Started(usize, Transition),
    Finished(usize, Transition),
}

impl Windows {
    pub(super) fn new(cx: &AsyncApp, mtm: MainThreadMarker) -> Result<Self> {
        ensure!(
            !cx.has_global::<Installed>(),
            "Codevisor menu bar mode is already active"
        );
        let app = NSApplication::sharedApplication(mtm);
        cx.update(|cx| {
            cx.set_global(Installed);
            presentation::sync(&app, None, cx);
            Ok(Self::start(cx, app, None))
        })
    }

    fn start(
        cx: &mut App,
        app: Retained<NSApplication>,
        main: Option<(AnyWindowHandle, &NSWindow)>,
    ) -> Self {
        let (sender, receiver) = unbounded();
        let observer = Observer::new(app.mtm(), sender.clone(), main.map(|(_, native)| native));
        let mut controller = Controller {
            app,
            manages_dock: main.is_none(),
            transitions: Transitions::default(),
            sender: sender.downgrade(),
        };
        cx.spawn(async move |cx| {
            while let Ok(event) = receiver.recv().await {
                let final_tray_show = controller.manages_dock && matches!(event, Event::Show(_));
                if !receiver.is_closed() || final_tray_show {
                    controller.handle(event, cx);
                }
            }
            if controller.manages_dock {
                cx.update(|cx| {
                    cx.remove_global::<Installed>();
                    set_policy(&controller.app, NSApplicationActivationPolicy::Regular, cx);
                });
            }
        })
        .detach();
        Self {
            observer,
            main: main.map(|(handle, _)| handle),
        }
    }

    pub(super) fn hide(&self, window: &Window) -> Result<()> {
        self.request(window, Event::Hide)
    }

    pub(super) fn show(&self, window: &Window) -> Result<()> {
        self.request(window, Event::Show)
    }

    fn request(&self, window: &Window, event: fn(AnyWindowHandle) -> Event) -> Result<()> {
        let handle = window.window_handle();
        ensure!(
            self.main
                .is_none_or(|main| main.window_id() == handle.window_id()),
            "Expected the registered main window"
        );
        native_window(window)?;
        self.observer
            .ivars()
            .try_send(event(handle))
            .context("Window controller is unavailable")
    }
}

impl Drop for Windows {
    fn drop(&mut self) {
        unsafe { NSNotificationCenter::defaultCenter().removeObserver(&self.observer) };
        self.observer.ivars().close();
    }
}

define_class!(
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[name = "CodevisorDesktopWindowObserver"]
    #[ivars = Sender<Event>]
    struct Observer;

    unsafe impl NSObjectProtocol for Observer {}

    impl Observer {
        #[unsafe(method(windowChanged:))]
        fn window_changed(&self, notification: &NSNotification) {
            let _ = self.ivars().try_send(Event::from_notification(notification));
        }
    }
);

impl Observer {
    fn new(
        mtm: MainThreadMarker,
        sender: Sender<Event>,
        window: Option<&NSWindow>,
    ) -> Retained<Self> {
        let observer = Self::alloc(mtm).set_ivars(sender);
        let observer: Retained<Self> = unsafe { msg_send![super(observer), init] };
        let center = NSNotificationCenter::defaultCenter();
        let object = window.map(|w| -> &objc2::runtime::AnyObject { w });
        for name in notifications() {
            unsafe {
                center.addObserver_selector_name_object(
                    &observer,
                    sel!(windowChanged:),
                    Some(name),
                    object,
                );
            }
        }
        observer
    }
}

struct Controller {
    app: Retained<NSApplication>,
    manages_dock: bool,
    transitions: Transitions,
    sender: async_channel::WeakSender<Event>,
}

impl Controller {
    fn handle(&mut self, event: Event, cx: &mut AsyncApp) {
        match event {
            Event::Show(handle) => self.show(handle, cx),
            Event::Hide(handle) => self.hide(handle, cx),
            Event::Started(id, transition) => self.transitions.started(id, transition),
            Event::Finished(id, transition) => {
                let step = self.transitions.finished(id, transition);
                if step != Step::Wait
                    && let Some(window) = self.app.windows().iter().find(|w| identity(w) == id)
                {
                    apply(&window, step);
                }
            }
            Event::Closing(id) => {
                self.transitions.close(id);
                return self.sync(Some(id), cx);
            }
            Event::Refresh => {}
        }
        self.sync(None, cx);
    }

    fn sync(&self, closing: Option<usize>, cx: &AsyncApp) {
        if self.manages_dock {
            cx.update(|cx| presentation::sync(&self.app, closing, cx));
        }
    }

    fn hide(&mut self, handle: AnyWindowHandle, cx: &mut AsyncApp) {
        let Ok(Ok((native, simple))) = handle.update(cx, |_, window, _| {
            native_window(window).map(|native| (native, window.is_simple_fullscreen()))
        }) else {
            return;
        };
        let state = WindowState::read(&native);
        let id = state.id;
        let step = self.transitions.hide(id, state.hide_step(simple));
        if step == Step::ExitSimpleFullScreen {
            let _ = handle.update(cx, |_, window, _| window.toggle_simple_fullscreen());
            let sender = self.sender.clone();
            cx.spawn(async move |_| {
                if let Some(sender) = sender.upgrade() {
                    let _ = sender.try_send(Event::Finished(id, Transition::ExitSimpleFullScreen));
                }
            })
            .detach();
        } else {
            apply(&native, step);
        }
    }

    fn show(&mut self, handle: AnyWindowHandle, cx: &mut AsyncApp) {
        let Ok(Ok(native)) = handle.update(cx, |_, window, _| native_window(window)) else {
            return;
        };
        self.transitions.show(identity(&native));
        if self.manages_dock {
            cx.update(|cx| set_policy(&self.app, NSApplicationActivationPolicy::Regular, cx));
        }
        if self.app.isHidden() {
            self.app.unhideWithoutActivation();
        }
        cx.update(|cx| cx.activate(true));
        if native.isMiniaturized() {
            native.deminiaturize(None);
        }
        if !native.isVisible()
            && let Some(view) = native.contentView()
        {
            view.setNeedsDisplay(true);
        }
        native.makeKeyAndOrderFront(None);
    }
}

fn apply(window: &NSWindow, step: Step) {
    match step {
        Step::ExitFullScreen => window.toggleFullScreen(None),
        Step::Deminiaturize => window.deminiaturize(None),
        Step::OrderOut => window.orderOut(None),
        Step::Wait | Step::ExitSimpleFullScreen => {}
    }
}

fn notifications() -> [&'static NSNotificationName; 10] {
    unsafe {
        [
            NSApplicationDidBecomeActiveNotification,
            NSWindowDidBecomeKeyNotification,
            NSWindowDidChangeOcclusionStateNotification,
            NSWindowDidMiniaturizeNotification,
            NSWindowDidDeminiaturizeNotification,
            NSWindowWillEnterFullScreenNotification,
            NSWindowDidEnterFullScreenNotification,
            NSWindowWillExitFullScreenNotification,
            NSWindowDidExitFullScreenNotification,
            NSWindowWillCloseNotification,
        ]
    }
}

impl Event {
    fn from_notification(notification: &NSNotification) -> Self {
        let Some(window) = notification
            .object()
            .and_then(|object| object.downcast::<NSWindow>().ok())
        else {
            return Self::Refresh;
        };
        let id = identity(&window);
        let name = notification.name();
        unsafe {
            if &*name == NSWindowWillCloseNotification {
                Self::Closing(id)
            } else if &*name == NSWindowWillEnterFullScreenNotification {
                Self::Started(id, Transition::EnterFullScreen)
            } else if &*name == NSWindowDidEnterFullScreenNotification {
                Self::Finished(id, Transition::EnterFullScreen)
            } else if &*name == NSWindowWillExitFullScreenNotification {
                Self::Started(id, Transition::ExitFullScreen)
            } else if &*name == NSWindowDidExitFullScreenNotification {
                Self::Finished(id, Transition::ExitFullScreen)
            } else if &*name == NSWindowDidDeminiaturizeNotification {
                Self::Finished(id, Transition::Deminiaturize)
            } else {
                Self::Refresh
            }
        }
    }
}

fn native_window(window: &Window) -> Result<Retained<NSWindow>> {
    let handle = HasWindowHandle::window_handle(window)?;
    let RawWindowHandle::AppKit(appkit) = handle.as_raw() else {
        bail!("Expected an AppKit window");
    };
    let view = unsafe { appkit.ns_view.cast::<NSView>().as_ref() };
    view.window().context("The GPUI view is detached")
}

fn identity(window: &NSWindow) -> usize {
    std::ptr::from_ref(window) as usize
}
