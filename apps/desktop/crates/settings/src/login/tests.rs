use super::*;

struct MockService {
    status: io::Result<Status>,
    after_change: Option<Status>,
    requests: Vec<bool>,
}

impl MockService {
    fn new(status: Status) -> Self {
        Self {
            status: Ok(status),
            after_change: None,
            requests: Vec::new(),
        }
    }
}

impl Service for MockService {
    fn status(&self) -> io::Result<Status> {
        self.status.as_ref().copied().map_err(|e| e.kind().into())
    }

    fn set(&mut self, enabled: bool) -> io::Result<()> {
        self.requests.push(enabled);
        let Some(next) = self.after_change.take() else {
            return Err(io::ErrorKind::PermissionDenied.into());
        };
        self.status = Ok(next);
        Ok(())
    }
}

#[test]
fn refresh_and_repeated_requests_never_write() {
    let mut service = MockService::new(Status::Registered(false));
    for enabled in [false, true, false] {
        service.status = Ok(Status::Registered(enabled));
        let expected = State::Current(Status::Registered(enabled));
        assert_eq!(Request::Refresh.apply(&mut service), expected);
        assert_eq!(Request::Set(enabled).apply(&mut service), expected);
    }
    assert!(service.requests.is_empty());
}

#[test]
fn only_explicit_changes_write_and_failures_restore_the_actual_value() {
    let mut service = MockService::new(Status::Registered(false));
    service.after_change = Some(Status::Registered(true));
    assert_eq!(
        Request::Set(true).apply(&mut service),
        State::Current(Status::Registered(true))
    );

    assert_eq!(
        Request::Set(false).apply(&mut service),
        State::ChangeFailed(true)
    );
    service.after_change = Some(Status::Registered(false));
    assert_eq!(
        Request::Set(false).apply(&mut service),
        State::Current(Status::Registered(false))
    );
    assert_eq!(service.requests, [true, false, false]);
}

#[test]
fn registration_requires_native_confirmation_and_can_require_approval() {
    let mut service = MockService::new(Status::Registered(false));
    service.after_change = Some(Status::Registered(false));
    assert_eq!(
        Request::Set(true).apply(&mut service),
        State::ChangeFailed(false)
    );

    service.after_change = Some(Status::NeedsApproval);
    let approval = State::Current(Status::NeedsApproval);
    assert_eq!(Request::Set(true).apply(&mut service), approval);
    assert_eq!(Request::Refresh.apply(&mut service), approval);
    assert_eq!(Request::Set(true).apply(&mut service), approval);
    assert_eq!(service.requests, [true, true]);
}

#[test]
fn an_unreadable_or_unowned_item_is_never_modified() {
    let mut service = MockService::new(Status::Unavailable(CONFLICT));
    for enabled in [true, false] {
        assert_eq!(
            Request::Set(enabled).apply(&mut service),
            State::Current(Status::Unavailable(CONFLICT))
        );
    }
    service.status = Err(io::ErrorKind::PermissionDenied.into());
    assert_eq!(
        Request::Set(true).apply(&mut service),
        State::Current(Status::Unavailable(READ_ERROR))
    );
    assert!(service.requests.is_empty());
}

#[test]
fn worktree_launches_bare_builds_and_staged_bundles_are_not_installations() {
    let root = Path::new(if cfg!(windows) { r"C:\" } else { "/" });
    let installed = root.join("home/target-user/.local/bin/codevisor-desktop");
    assert!(can_install(&installed, false, false));
    assert!(!can_install(&installed, true, false));
    assert!(!can_install(&installed, false, true));
    assert!(!can_install(Path::new("codevisor-desktop"), false, false));
    for path in [
        "repo/target/custom/codevisor-desktop",
        "cache/debug/codevisor-desktop",
        "cache/x86_64-pc-windows-msvc/Release/codevisor-desktop.exe",
        "repo/.artifacts/Codevisor Rust Alpha.app/Contents/MacOS/Codevisor Rust Alpha",
        "repo/.artifacts/linux-x64/codevisor-desktop",
        "private/var/folders/AppTranslocation/id/Codevisor Rust Alpha.app/Contents/MacOS/Codevisor Rust Alpha",
    ] {
        assert!(!can_install(&root.join(path), false, false), "{path}");
    }
}
