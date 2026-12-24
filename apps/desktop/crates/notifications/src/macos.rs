use super::*;
use block2::{DynBlock, RcBlock};
use objc2::{
    AnyThread, DefinedClass, define_class, msg_send,
    rc::{Retained, autoreleasepool},
    runtime::{Bool, ProtocolObject},
};
use objc2_app_kit::{NSBeep, NSSound};
use objc2_foundation::{
    NSArray, NSBundle, NSError, NSHomeDirectory, NSObject, NSObjectProtocol, NSString,
};
use objc2_user_notifications::{
    UNAuthorizationOptions as Options, UNAuthorizationStatus as Status, UNNotification,
    UNNotificationPresentationOptions as Presentation, UNNotificationRequest,
    UNNotificationResponse, UNNotificationSettings, UNNotificationSound,
    UNUserNotificationCenter as Center, UNUserNotificationCenterDelegate,
};
use prepared::PreparedSounds;
use requests::Destination;
use std::{ptr::NonNull, sync::mpsc::channel, time::Duration};

const CALLBACK_TIMEOUT: Duration = Duration::from_secs(10);

pub(super) fn start(
    profile: Profile,
    mut queue: mpsc::UnboundedReceiver<Command>,
    activate: mpsc::UnboundedSender<Activation>,
) {
    std::thread::Builder::new()
        .name("chat-notifications".into())
        .spawn(move || {
            let mut mac = autoreleasepool(|_| Mac::new(profile, activate));
            while let Some(command) = queue.blocking_recv() {
                autoreleasepool(|_| mac.handle(command));
            }
        })
        .expect("start notification worker");
}

struct Mac {
    profile: Profile,
    center: Option<Retained<Center>>,
    _delegate: Retained<Delegate>,
    playing: Option<Retained<NSSound>>,
    prepared: Option<PreparedSounds>,
}

struct Routing {
    profile: ProfileId,
    activate: mpsc::UnboundedSender<Activation>,
}

impl Mac {
    fn new(profile: Profile, activate: mpsc::UnboundedSender<Activation>) -> Self {
        let delegate = Delegate::new(profile.id, activate);
        let center = NSBundle::mainBundle()
            .bundleIdentifier()
            .filter(|id| id.to_string().starts_with(ProfileId::APP_PREFIX))
            .map(|_| {
                let center = Center::currentNotificationCenter();
                center.setDelegate(Some(ProtocolObject::from_ref(&*delegate)));
                center
            });
        Self {
            profile,
            center,
            _delegate: delegate,
            playing: None,
            prepared: None,
        }
    }
}

impl Backend for Mac {
    fn authorization_status(&mut self) -> NotificationAuthorization {
        let Some(center) = &self.center else {
            return NotificationAuthorization::Unavailable;
        };
        let (tx, rx) = channel();
        let status = RcBlock::new(move |settings: NonNull<UNNotificationSettings>| {
            let _ = tx.send(unsafe { settings.as_ref() }.authorizationStatus());
        });
        center.getNotificationSettingsWithCompletionHandler(&status);
        match rx.recv_timeout(CALLBACK_TIMEOUT) {
            Ok(Status::NotDetermined) => NotificationAuthorization::NotDetermined,
            Ok(Status::Denied) => NotificationAuthorization::Denied,
            Ok(Status::Authorized) => NotificationAuthorization::Authorized,
            Ok(Status::Provisional) => NotificationAuthorization::Provisional,
            _ => NotificationAuthorization::Unavailable,
        }
    }

    fn request_authorization(&mut self) -> NotificationAuthorization {
        let status = self.authorization_status();
        if status != NotificationAuthorization::NotDetermined {
            return status;
        }
        let Some(center) = &self.center else {
            return NotificationAuthorization::Unavailable;
        };
        let (tx, rx) = channel();
        let done = RcBlock::new(move |_: Bool, _: *mut NSError| {
            let _ = tx.send(());
        });
        center.requestAuthorizationWithOptions_completionHandler(
            Options::Alert | Options::Sound,
            &done,
        );
        let _ = rx.recv_timeout(Duration::from_secs(120));
        self.authorization_status()
    }

    fn configure_sounds(&mut self) {
        let directory = Path::new(&NSHomeDirectory().to_string()).join("Library/Sounds");
        self.prepared = Some(PreparedSounds::new(&self.profile, directory));
    }

    fn forget_prepared_sound(&mut self, path: Option<&str>) -> bool {
        self.prepared
            .as_ref()
            .is_none_or(|cache| cache.forget(path).is_ok())
    }

    fn clear(&mut self, key: ChatKey) {
        let Some(center) = &self.center else { return };
        let ids = requests::chat_identifiers(self.profile.id, key);
        remove(center, &ids);
    }

    fn reset(&mut self) -> bool {
        if let Some(sound) = self.playing.take() {
            sound.stop();
        }
        self.center
            .as_deref()
            .is_none_or(|center| clear_profile(center, self.profile.id))
    }

    fn play(&mut self, path: &str, result: Option<oneshot::Sender<bool>>) {
        if let Some(sound) = self.playing.take() {
            sound.stop();
        }
        let file = Path::new(path);
        if self.profile.sound_file(file) {
            self.playing = NSSound::initWithContentsOfFile_byReference(
                NSSound::alloc(),
                &NSString::from_str(path),
                true,
            );
        }
        let played = self.playing.as_ref().is_some_and(|sound| sound.play());
        if let Some(reply) = result {
            let _ = reply.send(played);
        } else if !played {
            NSBeep();
        }
    }

    fn show(&mut self, banner: Banner, target: Option<ChatTarget>, sound: Option<&str>) -> bool {
        let status = if target.is_none() {
            self.request_authorization()
        } else {
            self.authorization_status()
        };
        if !matches!(
            status,
            NotificationAuthorization::Authorized | NotificationAuthorization::Provisional
        ) {
            return false;
        }
        let Some(center) = &self.center else {
            return false;
        };
        let sound = sound.map(|path| {
            self.prepared
                .as_ref()
                .filter(|_| self.profile.sound_file(Path::new(path)))
                .and_then(|cache| {
                    cache
                        .prepare(path, target.as_ref().map(|chat| chat.key))
                        .ok()
                })
                .map(|name| UNNotificationSound::soundNamed(&NSString::from_str(&name)))
                .unwrap_or_else(UNNotificationSound::defaultSound)
        });
        let request = requests::build(self.profile.id, &banner, target.as_ref(), sound.as_deref());
        let (tx, rx) = channel();
        let done = RcBlock::new(move |error: *mut NSError| {
            let _ = tx.send(error.is_null());
        });
        center.addNotificationRequest_withCompletionHandler(&request, Some(&done));
        rx.recv_timeout(CALLBACK_TIMEOUT).unwrap_or(false)
    }
}

fn remove(center: &Center, ids: &NSArray<NSString>) {
    center.removePendingNotificationRequestsWithIdentifiers(ids);
    center.removeDeliveredNotificationsWithIdentifiers(ids);
}

fn clear_profile(center: &Center, profile: ProfileId) -> bool {
    let (pending, pending_ids) = channel();
    let (delivered, delivered_ids) = channel();
    let collect_pending = RcBlock::new(move |items: NonNull<NSArray<UNNotificationRequest>>| {
        let ids = unsafe { items.as_ref() }
            .iter()
            .filter_map(|request| requests::owned_identifier(profile, &request))
            .collect::<Vec<_>>();
        let _ = pending.send(ids);
    });
    let collect_delivered = RcBlock::new(move |items: NonNull<NSArray<UNNotification>>| {
        let ids = unsafe { items.as_ref() }
            .iter()
            .filter_map(|notification| requests::owned_identifier(profile, &notification.request()))
            .collect::<Vec<_>>();
        let _ = delivered.send(ids);
    });
    center.getPendingNotificationRequestsWithCompletionHandler(&collect_pending);
    center.getDeliveredNotificationsWithCompletionHandler(&collect_delivered);

    let mut complete = true;
    for result in [pending_ids, delivered_ids] {
        match result.recv_timeout(CALLBACK_TIMEOUT) {
            Ok(ids) if !ids.is_empty() => {
                let ids: Vec<_> = ids.iter().map(|id| NSString::from_str(id)).collect();
                remove(center, &NSArray::from_retained_slice(&ids));
            }
            Ok(_) => {}
            Err(_) => complete = false,
        }
    }
    complete
}

define_class!(
    #[unsafe(super(NSObject))]
    #[ivars = Box<Routing>]
    struct Delegate;

    unsafe impl NSObjectProtocol for Delegate {}
    unsafe impl UNUserNotificationCenterDelegate for Delegate {
        #[unsafe(method(userNotificationCenter:willPresentNotification:withCompletionHandler:))]
        fn present(
            &self,
            _: &Center,
            notification: &UNNotification,
            done: &DynBlock<dyn Fn(Presentation)>,
        ) {
            let options = if let Some(Destination::Test) =
                requests::destination(self.ivars().profile, &notification.request())
            {
                Presentation::Banner | Presentation::List | Presentation::Sound
            } else {
                Presentation::empty()
            };
            done.call((options,));
        }

        #[unsafe(method(userNotificationCenter:didReceiveNotificationResponse:withCompletionHandler:))]
        fn receive(
            &self,
            _: &Center,
            response: &UNNotificationResponse,
            done: &DynBlock<dyn Fn()>,
        ) {
            let routing = self.ivars();
            if let Some(Destination::Chat(target)) =
                requests::destination(routing.profile, &response.notification().request())
            {
                let _ = routing.activate.send(target);
            }
            done.call(());
        }
    }
);

impl Delegate {
    fn new(profile: ProfileId, activate: mpsc::UnboundedSender<Activation>) -> Retained<Self> {
        let object = Self::alloc().set_ivars(Box::new(Routing { profile, activate }));
        unsafe { msg_send![super(object), init] }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn native_delegate_registers_and_retains_profile_routing() {
        let profile = Profile::new(std::path::Path::new("/tmp/desktop-notifications-test"));
        let (sender, mut receiver) = mpsc::unbounded_channel();
        let delegate = Delegate::new(profile.id, sender);
        assert_eq!(delegate.ivars().profile, profile.id);
        assert!(!receiver.is_closed());
        drop(delegate);
        assert!(receiver.is_closed());
        assert!(receiver.try_recv().is_err());
    }
}
