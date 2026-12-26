use super::WindowState;
use block2::RcBlock;
use objc2::{MainThreadMarker, rc::Retained, sel};
use objc2_app_kit::{
    NSAlert, NSAlertFirstButtonReturn, NSAlertStyle, NSApplication, NSControlStateValueOn,
    NSModalResponse, NSWindow,
};
use objc2_foundation::{NSObjectProtocol, ns_string};

#[derive(Debug, PartialEq, Eq)]
pub struct QuitConfirmation {
    pub suppress: bool,
}

fn host(app: &NSApplication) -> Option<Retained<NSWindow>> {
    app.keyWindow()
        .into_iter()
        .chain(app.mainWindow())
        .chain(app.orderedWindows().iter())
        .find(|window| {
            WindowState::read(window).can_host_quit()
                && window.sheetParent().is_none()
                && window.attachedSheet().is_none()
        })
}

fn result(response: NSModalResponse, suppress: bool) -> Option<QuitConfirmation> {
    (response == NSAlertFirstButtonReturn).then_some(QuitConfirmation { suppress })
}

pub async fn confirm_quit() -> Option<QuitConfirmation> {
    let mtm = MainThreadMarker::new()?;
    let app = NSApplication::sharedApplication(mtm);
    let alert = NSAlert::new(mtm);
    alert.setMessageText(ns_string!("Are you sure you want to quit?"));
    alert.setAlertStyle(NSAlertStyle::Warning);
    alert.setShowsSuppressionButton(true);
    if let Some(check) = alert.suppressionButton() {
        check.setTitle(ns_string!("Do not ask me again"));
    }
    alert.addButtonWithTitle(ns_string!("Quit"));
    alert
        .addButtonWithTitle(ns_string!("Cancel"))
        .setKeyEquivalent(ns_string!("\u{1b}"));
    if app.respondsToSelector(sel!(activate)) {
        app.activate();
    } else {
        #[allow(deprecated)]
        app.activateIgnoringOtherApps(true);
    }
    let response = if let Some(window) = host(&app) {
        let (sender, receiver) = async_channel::bounded(1);
        let completion = RcBlock::new(move |response: NSModalResponse| {
            let _ = sender.try_send(response);
        });
        window.makeKeyAndOrderFront(None);
        alert.beginSheetModalForWindow_completionHandler(&window, Some(&completion));
        drop(completion);
        receiver.recv().await.ok()?
    } else {
        alert.runModal()
    };
    let suppress = alert
        .suppressionButton()
        .is_some_and(|button| button.state() == NSControlStateValueOn);
    result(response, suppress)
}

#[cfg(test)]
mod tests {
    use super::*;
    use objc2_app_kit::NSAlertSecondButtonReturn;

    #[test]
    fn cancelling_never_changes_the_quit_preference() {
        for checked in [false, true] {
            assert_eq!(result(NSAlertSecondButtonReturn, checked), None);
            assert_eq!(result(-1, checked), None);
            assert_eq!(
                result(NSAlertFirstButtonReturn, checked),
                Some(QuitConfirmation { suppress: checked })
            );
        }
    }
}
