use super::{IDENTIFIER, NAME};
use std::path::Path;

#[cfg(target_os = "macos")]
use {
    super::{Request, Service, State, Status},
    objc2::{available, rc::autoreleasepool},
    objc2_foundation::NSBundle,
    objc2_service_management::{SMAppService, SMAppServiceStatus},
    std::io,
};

fn alpha_bundle(id: Option<&str>, executable: &Path, home: Option<&Path>) -> bool {
    if id != Some(IDENTIFIER) || !executable.ends_with(Path::new("Contents/MacOS").join(NAME)) {
        return false;
    }
    let Some(bundle) = executable.ancestors().nth(3) else {
        return false;
    };
    let in_applications = bundle.starts_with("/Applications")
        || home.is_some_and(|dir| bundle.starts_with(dir.join("Applications")));
    in_applications && bundle.extension().is_some_and(|ext| ext == "app")
}

#[cfg(target_os = "macos")]
pub(super) fn run(request: Request, executable: &Path) -> State {
    autoreleasepool(|_| {
        let id = NSBundle::mainBundle()
            .bundleIdentifier()
            .map(|value| value.to_string());
        if !alpha_bundle(id.as_deref(), executable, std::env::home_dir().as_deref()) {
            return State::Ineligible(
                "Move Codevisor Rust Alpha to Applications to enable Open at login.",
            );
        }
        if !available!(macos = 13.0) {
            return State::Ineligible("Open at login requires macOS 13 or later.");
        }

        // SAFETY: The main bundle is the installed Rust Alpha and SMAppService is available.
        let mut app = unsafe { SMAppService::mainAppService() };
        request.apply(&mut app)
    })
}

#[cfg(target_os = "macos")]
impl Service for objc2::rc::Retained<SMAppService> {
    fn status(&self) -> io::Result<Status> {
        // SAFETY: The service stays in the worker's autorelease pool for this operation.
        match unsafe { SMAppService::status(self) } {
            SMAppServiceStatus::Enabled => Ok(Status::Registered(true)),
            SMAppServiceStatus::NotRegistered => Ok(Status::Registered(false)),
            SMAppServiceStatus::RequiresApproval => Ok(Status::NeedsApproval),
            _ => Err(io::ErrorKind::NotFound.into()),
        }
    }

    fn set(&mut self, enabled: bool) -> io::Result<()> {
        // SAFETY: Only the main app service is used, after an explicit switch change.
        let result = unsafe {
            if enabled {
                self.registerAndReturnError()
            } else {
                self.unregisterAndReturnError()
            }
        };
        result.map_err(|_| io::ErrorKind::Other.into())
    }
}

#[cfg(target_os = "macos")]
pub(super) fn open_login_items() {
    // SAFETY: Called on the UI thread only in response to an Alpha approval request.
    unsafe { SMAppService::openSystemSettingsLoginItems() }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_alpha_main_bundle_qualifies() {
        let app =
            Path::new("/Applications/Codevisor Rust Alpha.app/Contents/MacOS/Codevisor Rust Alpha");
        assert!(alpha_bundle(
            Some("com.851labs.Codevisor.Rust.Alpha"),
            app,
            None
        ));
        let home = Path::new("/Users/Dev");
        assert!(alpha_bundle(
            Some(IDENTIFIER),
            &home.join("Applications/Codevisor Rust Alpha.app/Contents/MacOS/Codevisor Rust Alpha"),
            Some(home)
        ));
        for id in [
            None,
            Some("com.851labs.Codevisor.Alpha"),
            Some("com.851labs.Codevisor.Rust.Development.ab12"),
        ] {
            assert!(!alpha_bundle(id, app, None));
        }
        assert!(!alpha_bundle(
            Some(IDENTIFIER),
            Path::new("/Applications/Codevisor Rust Alpha"),
            None
        ));
        assert!(!alpha_bundle(
            Some(IDENTIFIER),
            Path::new(
                "/Volumes/Installer/Codevisor Rust Alpha.app/Contents/MacOS/Codevisor Rust Alpha"
            ),
            None
        ));
    }
}
