mod windows;

use crate::{
    icon,
    menu::{Actions, MENU},
};
use anyhow::{Context, Result};
use gpui::{AsyncApp, Window};
use objc2::{
    AnyThread, DefinedClass, MainThreadMarker, MainThreadOnly, define_class, msg_send,
    rc::Retained, sel,
};
use objc2_app_kit::{
    NSAccessibility, NSImage, NSMenu, NSMenuItem, NSStatusBar, NSStatusItem,
    NSVariableStatusItemLength,
};
use objc2_foundation::{NSData, NSObject, NSObjectProtocol, NSSize, NSString, ns_string};
use windows::Windows;
pub use windows::{
    MainWindow,
    quit::{QuitConfirmation, confirm_quit},
};

const POINT_SIZE: u32 = 18;

pub(super) struct Tray {
    item: Retained<NSStatusItem>,
    _target: Retained<Target>,
    windows: Windows,
}

impl Tray {
    pub(super) async fn install(cx: &AsyncApp, actions: Actions) -> Result<Self> {
        let mtm =
            MainThreadMarker::new().context("Install the Codevisor menu on the main thread")?;
        let image = template_image()?;
        let bar = NSStatusBar::systemStatusBar();
        let item = bar.statusItemWithLength(NSVariableStatusItemLength);
        let Some(button) = item.button(mtm) else {
            bar.removeStatusItem(&item);
            anyhow::bail!("AppKit did not create a status button");
        };
        let windows = Windows::new(cx, mtm).inspect_err(|_| bar.removeStatusItem(&item))?;
        button.setImage(Some(&image));
        button.setAccessibilityLabel(Some(ns_string!("Codevisor")));
        button.setToolTip(Some(ns_string!("Codevisor")));

        let target = Target::new(mtm, actions);
        item.setMenu(Some(&target.menu()));
        Ok(Self {
            item,
            _target: target,
            windows,
        })
    }

    pub(super) fn hide(&self, window: &Window) -> Result<()> {
        self.windows.hide(window)
    }

    pub(super) fn show(&self, window: &Window) -> Result<()> {
        self.windows.show(window)
    }
}

impl Drop for Tray {
    fn drop(&mut self) {
        self.item.setMenu(None);
        NSStatusBar::systemStatusBar().removeStatusItem(&self.item);
    }
}

fn template_image() -> Result<Retained<NSImage>> {
    let png = icon::Mark::load()?.template(POINT_SIZE * 2)?.encode_png()?;
    let image = NSImage::initWithData(NSImage::alloc(), &NSData::with_bytes(&png))
        .context("AppKit could not load the Codevisor mark")?;
    image.setSize(NSSize::new(POINT_SIZE.into(), POINT_SIZE.into()));
    image.setTemplate(true);
    image.setAccessibilityDescription(Some(ns_string!("Codevisor")));
    Ok(image)
}

define_class!(
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[name = "CodevisorDesktopStatusTarget"]
    #[ivars = Actions]
    struct Target;

    unsafe impl NSObjectProtocol for Target {}

    impl Target {
        #[unsafe(method(selectItem:))]
        fn select_item(&self, item: &NSMenuItem) {
            if let Ok(id) = i32::try_from(item.tag()) {
                self.ivars().select(id);
            }
        }
    }
);

impl Target {
    fn new(mtm: MainThreadMarker, actions: Actions) -> Retained<Self> {
        let target = Self::alloc(mtm).set_ivars(actions);
        unsafe { msg_send![super(target), init] }
    }

    fn menu(&self) -> Retained<NSMenu> {
        let menu = NSMenu::new(self.mtm());
        for (id, action) in MENU {
            let Some(action) = action else {
                menu.addItem(&NSMenuItem::separatorItem(self.mtm()));
                continue;
            };
            let title = NSString::from_str(action.title());
            unsafe {
                let item = menu.addItemWithTitle_action_keyEquivalent(
                    &title,
                    Some(sel!(selectItem:)),
                    ns_string!(""),
                );
                item.setTag(id as isize);
                item.setTarget(Some(self));
            }
        }
        menu
    }
}
