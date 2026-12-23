use super::*;
use block2::{DynBlock, RcBlock};
use objc2::{
    AnyThread, DefinedClass, define_class, msg_send,
    rc::{Retained, autoreleasepool},
    runtime::{AnyObject, Bool, ProtocolObject},
};
use objc2_app_kit::{NSBeep, NSSound};
use objc2_foundation::{
    NSArray, NSBundle, NSDictionary, NSError, NSHomeDirectory, NSNumber, NSObject,
    NSObjectProtocol, NSString, ns_string,
};
use objc2_user_notifications::{
    UNAuthorizationOptions as Options, UNAuthorizationStatus as Status,
    UNMutableNotificationContent, UNNotification, UNNotificationInterruptionLevel,
    UNNotificationPresentationOptions as Presentation, UNNotificationRequest,
    UNNotificationResponse, UNNotificationSettings, UNNotificationSound,
    UNUserNotificationCenter as Center, UNUserNotificationCenterDelegate,
};
use std::{fs, io, path::Path, ptr::NonNull, sync::mpsc::channel, time::Duration};

const CALLBACK_TIMEOUT: Duration = Duration::from_secs(10);

pub(super) fn start(
    mut queue: mpsc::UnboundedReceiver<Command>,
    activate: mpsc::UnboundedSender<Activation>,
) {
    std::thread::Builder::new()
        .name("chat-notifications".into())
        .spawn(move || {
            let mut mac = autoreleasepool(|_| Mac::new(activate));
            while let Some(command) = queue.blocking_recv() {
                autoreleasepool(|_| mac.handle(command));
            }
        })
        .expect("start notification worker");
}

struct Mac {
    center: Option<Retained<Center>>,
    // The center's delegate is weak.
    _delegate: Retained<Delegate>,
    playing: Option<Retained<NSSound>>,
}

impl Mac {
    fn new(activate: mpsc::UnboundedSender<Activation>) -> Self {
        let object = Delegate::alloc().set_ivars(activate);
        // SAFETY: NSObject's designated initializer.
        let delegate: Retained<Delegate> = unsafe { msg_send![super(object), init] };
        // Accessing the center from an unbundled cargo binary aborts.
        let center = NSBundle::mainBundle().bundleIdentifier().map(|_| {
            let center = Center::currentNotificationCenter();
            center.setDelegate(Some(ProtocolObject::from_ref(&*delegate)));
            center
        });
        Self {
            center,
            _delegate: delegate,
            playing: None,
        }
    }
}

impl Backend for Mac {
    fn prepare(&mut self) {
        if let Some(center) = &self.center {
            authorized(center, true);
        }
    }

    fn clear(&mut self, session: &str) {
        let Some(center) = &self.center else { return };
        let ids = NSArray::from_retained_slice(
            &[
                ChatAttentionKind::Finished,
                ChatAttentionKind::ActionRequired,
            ]
            .map(|kind| identifier(session, kind)),
        );
        center.removeDeliveredNotificationsWithIdentifiers(&ids);
        center.removePendingNotificationRequestsWithIdentifiers(&ids);
    }

    fn play(&mut self, path: &str) {
        if let Some(sound) = self.playing.take() {
            sound.stop();
        }
        self.playing = NSSound::initWithContentsOfFile_byReference(
            NSSound::alloc(),
            &NSString::from_str(path),
            true,
        );
        if !self.playing.as_ref().is_some_and(|sound| sound.play()) {
            NSBeep();
        }
    }

    fn show(&mut self, banner: Banner, sound: Option<&str>) -> bool {
        let Some(center) = &self.center else {
            return false;
        };
        if !authorized(center, banner.target.is_none()) {
            return false;
        }
        let request = request(&banner, sound);
        let (tx, rx) = channel();
        let done = RcBlock::new(move |error: *mut NSError| {
            let _ = tx.send(error.is_null());
        });
        center.addNotificationRequest_withCompletionHandler(&request, Some(&done));
        rx.recv_timeout(CALLBACK_TIMEOUT).unwrap_or(false)
    }
}

fn authorized(center: &Center, prompt: bool) -> bool {
    let (tx, rx) = channel();
    let status = RcBlock::new(move |settings: NonNull<UNNotificationSettings>| {
        // SAFETY: the center provides valid settings during this callback.
        let _ = tx.send(unsafe { settings.as_ref() }.authorizationStatus());
    });
    center.getNotificationSettingsWithCompletionHandler(&status);
    match rx.recv_timeout(CALLBACK_TIMEOUT) {
        Ok(Status::Authorized | Status::Provisional) => true,
        Ok(Status::NotDetermined) if prompt => {
            let (tx, rx) = channel();
            let done = RcBlock::new(move |allowed: Bool, _: *mut NSError| {
                let _ = tx.send(allowed.as_bool());
            });
            center.requestAuthorizationWithOptions_completionHandler(
                Options::Alert | Options::Sound,
                &done,
            );
            rx.recv_timeout(Duration::from_secs(120)).unwrap_or(false)
        }
        _ => false,
    }
}

fn kind_name(kind: ChatAttentionKind) -> &'static str {
    match kind {
        ChatAttentionKind::Finished => "finished",
        ChatAttentionKind::ActionRequired => "actionRequired",
    }
}

fn identifier(session: &str, kind: ChatAttentionKind) -> Retained<NSString> {
    NSString::from_str(&format!(
        "codevisor.chat.{}.{}",
        session.to_ascii_uppercase(),
        kind_name(kind)
    ))
}

fn request(banner: &Banner, sound: Option<&str>) -> Retained<UNNotificationRequest> {
    let content = UNMutableNotificationContent::new();
    content.setTitle(&NSString::from_str(&banner.title));
    content.setBody(&NSString::from_str(&banner.body));
    content.setCategoryIdentifier(ns_string!("CODEVISOR_CHAT_ATTENTION"));
    content.setInterruptionLevel(UNNotificationInterruptionLevel::Active);
    let event = Uuid::new_v4();
    let (id, session, server) = match &banner.target {
        Some(target) => (
            identifier(&target.session_id, banner.kind),
            target.session_id.clone(),
            target.server_id.as_str(),
        ),
        None => (
            NSString::from_str(&format!("codevisor.chat.test.{event}")),
            Uuid::new_v4().to_string(),
            "test",
        ),
    };
    content.setThreadIdentifier(&NSString::from_str(&format!("chat.{session}")));
    content.setTargetContentIdentifier(Some(&NSString::from_str(&session)));
    let info = NSDictionary::<NSString, AnyObject>::from_slices(
        &[
            ns_string!("sessionId"),
            ns_string!("serverId"),
            ns_string!("kind"),
            ns_string!("eventId"),
            ns_string!("isTest"),
        ],
        &[
            &NSString::from_str(&session),
            &NSString::from_str(server),
            &NSString::from_str(kind_name(banner.kind)),
            &NSString::from_str(&event.to_string()),
            &NSNumber::new_bool(banner.target.is_none()),
        ],
    );
    // SAFETY: all keys are strings and values are immutable property-list objects.
    unsafe { content.setUserInfo(info.cast_unchecked()) };
    if let Some(path) = sound {
        let directory = Path::new(&NSHomeDirectory().to_string()).join("Library/Sounds");
        let sound = prepare_sound(Path::new(path), &directory)
            .map(|name| UNNotificationSound::soundNamed(&NSString::from_str(&name)))
            .unwrap_or_else(|_| UNNotificationSound::defaultSound());
        content.setSound(Some(&sound));
    }
    UNNotificationRequest::requestWithIdentifier_content_trigger(&id, &content, None)
}

fn prepare_sound(source: &Path, directory: &Path) -> io::Result<String> {
    let extension = source
        .extension()
        .unwrap_or_default()
        .to_string_lossy()
        .to_ascii_lowercase();
    if !source.is_absolute() || !matches!(extension.as_str(), "aif" | "aiff" | "caf" | "wav") {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    let metadata = source.metadata()?;
    if !metadata.is_file() {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    let stem: String = source
        .file_stem()
        .unwrap_or_default()
        .to_string_lossy()
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '_' {
                c
            } else {
                '-'
            }
        })
        .collect();
    let name = format!("Codevisor-Rust-{stem}.{extension}");
    let destination = directory.join(&name);
    if let Ok(existing) = destination.symlink_metadata()
        && existing.is_file()
        && metadata.len() == existing.len()
        && metadata.modified()? == existing.modified()?
    {
        return Ok(name);
    }
    fs::create_dir_all(directory)?;
    let mut temp = tempfile::NamedTempFile::new_in(directory)?;
    io::copy(&mut fs::File::open(source)?, &mut temp)?;
    temp.as_file().set_modified(metadata.modified()?)?;
    temp.persist(destination)?;
    Ok(name)
}

define_class!(
    // SAFETY: NSObject has no subclass requirements. The sender is thread-safe.
    #[unsafe(super(NSObject))]
    #[ivars = mpsc::UnboundedSender<Activation>]
    struct Delegate;

    unsafe impl NSObjectProtocol for Delegate {}
    unsafe impl UNUserNotificationCenterDelegate for Delegate {
        #[unsafe(method(userNotificationCenter:willPresentNotification:withCompletionHandler:))]
        fn present(&self, _: &Center, notification: &UNNotification, done: &DynBlock<dyn Fn(Presentation)>) {
            // This delegate is called for foreground delivery only.
            let options = if notification.request().identifier().to_string().starts_with("codevisor.chat.test.") {
                Presentation::Banner | Presentation::List | Presentation::Sound
            } else {
                Presentation::empty()
            };
            done.call((options,));
        }

        #[unsafe(method(userNotificationCenter:didReceiveNotificationResponse:withCompletionHandler:))]
        fn receive(&self, _: &Center, response: &UNNotificationResponse, done: &DynBlock<dyn Fn()>) {
            if let Some(target) = activation(&response.notification().request()) {
                target.dispatch(self.ivars());
            }
            done.call(());
        }
    }
);

fn activation(request: &UNNotificationRequest) -> Option<Activation> {
    let info = request.content().userInfo();
    if info
        .objectForKey(ns_string!("isTest"))?
        .downcast_ref::<NSNumber>()?
        .boolValue()
    {
        return None;
    }
    let string = |key: &NSString| {
        Some(
            info.objectForKey(key)?
                .downcast_ref::<NSString>()?
                .to_string(),
        )
    };
    Some(Activation {
        session_id: string(ns_string!("sessionId"))?,
        server_id: string(ns_string!("serverId"))?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn requests_use_stable_session_keys_and_never_route_tests() {
        autoreleasepool(|_| {
            let mut banner = Banner {
                title: "Chat finished".into(),
                body: "Fix search".into(),
                target: Some(Activation {
                    session_id: "4d875277-c3ce-427d-bfd4-7cffdb7d83c9".into(),
                    server_id: "server-1".into(),
                }),
                kind: ChatAttentionKind::Finished,
            };
            let chat = request(&banner, None);
            assert_eq!(
                chat.identifier().to_string(),
                "codevisor.chat.4D875277-C3CE-427D-BFD4-7CFFDB7D83C9.finished"
            );
            assert_eq!(activation(&chat), banner.target);
            assert!(chat.content().sound().is_none());
            banner.target = None;
            let test = request(&banner, None);
            assert!(
                test.identifier()
                    .to_string()
                    .starts_with("codevisor.chat.test.")
            );
            assert_eq!(activation(&test), None);
        });
    }

    #[test]
    fn preparation_sanitizes_and_refreshes_supported_files_only() {
        let temp = tempfile::tempdir().unwrap();
        let destination = temp.path().join("Sounds");
        let path = temp.path().join("Chime (1).WAV");
        fs::write(&path, b"one").unwrap();
        let name = prepare_sound(&path, &destination).unwrap();
        assert_eq!(name, "Codevisor-Rust-Chime--1-.wav");
        assert_eq!(fs::read(destination.join(&name)).unwrap(), b"one");
        fs::write(&path, b"second").unwrap();
        prepare_sound(&path, &destination).unwrap();
        assert_eq!(fs::read(destination.join(name)).unwrap(), b"second");
        let unsupported = temp.path().join("other.mp3");
        fs::write(&unsupported, b"unsupported").unwrap();
        assert!(prepare_sound(&unsupported, &destination).is_err());
    }
}
