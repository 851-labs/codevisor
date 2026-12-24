use super::{Activation, Banner, ChatAttentionKind, ChatKey, ChatTarget, ProfileId};
use objc2::{rc::Retained, runtime::AnyObject};
use objc2_foundation::{NSArray, NSDictionary, NSNumber, NSString, ns_string};
use objc2_user_notifications::{
    UNMutableNotificationContent, UNNotificationInterruptionLevel, UNNotificationRequest,
    UNNotificationSound,
};
use uuid::Uuid;

const KINDS: [ChatAttentionKind; 2] = [
    ChatAttentionKind::Finished,
    ChatAttentionKind::ActionRequired,
];

#[derive(Debug, PartialEq, Eq)]
pub(super) enum Destination {
    Chat(Activation),
    Test,
}

pub(super) fn chat_identifiers(profile: ProfileId, key: ChatKey) -> Retained<NSArray<NSString>> {
    let thread = chat_thread(profile, key);
    NSArray::from_retained_slice(&KINDS.map(|kind| identifier(&thread, kind)))
}

pub(super) fn build(
    profile: ProfileId,
    banner: &Banner,
    target: Option<&ChatTarget>,
    sound: Option<&UNNotificationSound>,
) -> Retained<UNNotificationRequest> {
    let event = Uuid::new_v4().to_string();
    let thread = match target {
        Some(chat) => chat_thread(profile, chat.key),
        None => format!("{}.test.{event}", profile.app_id()),
    };
    let id = if target.is_some() {
        identifier(&thread, banner.kind)
    } else {
        NSString::from_str(&thread)
    };
    let session = match target {
        Some(chat) => NSString::from_str(&chat.activation.session_id),
        None => NSString::from_str(&Uuid::new_v4().to_string()),
    };
    let server = target.map_or("test", |chat| chat.activation.server_id.as_str());

    let content = UNMutableNotificationContent::new();
    content.setTitle(&NSString::from_str(&banner.title));
    content.setBody(&NSString::from_str(&banner.body));
    content.setCategoryIdentifier(ns_string!("CODEVISOR_CHAT_ATTENTION"));
    content.setInterruptionLevel(UNNotificationInterruptionLevel::Active);
    content.setThreadIdentifier(&NSString::from_str(&thread));
    content.setTargetContentIdentifier(Some(&NSString::from_str(&thread)));
    let info = NSDictionary::<NSString, AnyObject>::from_slices(
        &[
            ns_string!("sessionId"),
            ns_string!("serverId"),
            ns_string!("kind"),
            ns_string!("eventId"),
            ns_string!("isTest"),
        ],
        &[
            &session,
            &NSString::from_str(server),
            &NSString::from_str(kind_name(banner.kind)),
            &NSString::from_str(&event),
            &NSNumber::new_bool(target.is_none()),
        ],
    );
    unsafe { content.setUserInfo(info.cast_unchecked()) };
    content.setSound(sound);
    UNNotificationRequest::requestWithIdentifier_content_trigger(&id, &content, None)
}

pub(super) fn owned_identifier(
    profile: ProfileId,
    request: &UNNotificationRequest,
) -> Option<String> {
    destination(profile, request).map(|_| request.identifier().to_string())
}

pub(super) fn destination(
    profile: ProfileId,
    request: &UNNotificationRequest,
) -> Option<Destination> {
    let id = request.identifier().to_string();
    let suffix = id.strip_prefix(&format!("{}.", profile.app_id()))?;
    let info = request.content().userInfo();
    let string = |key: &NSString| {
        Some(
            info.objectForKey(key)?
                .downcast_ref::<NSString>()?
                .to_string(),
        )
    };
    if info
        .objectForKey(ns_string!("isTest"))?
        .downcast_ref::<NSNumber>()?
        .boolValue()
    {
        let event = string(ns_string!("eventId"))?;
        Uuid::try_parse(&event).ok()?;
        return (suffix.strip_prefix("test.")? == event).then_some(Destination::Test);
    }
    let target = Activation {
        session_id: string(ns_string!("sessionId"))?,
        server_id: string(ns_string!("serverId"))?,
    }
    .scoped(profile)?;
    let kind = string(ns_string!("kind"))?;
    let kind = KINDS
        .into_iter()
        .find(|candidate| kind_name(*candidate) == kind)?;
    let expected = identifier(&chat_thread(profile, target.key), kind);
    (request.identifier() == expected).then_some(Destination::Chat(target.activation))
}

fn chat_thread(profile: ProfileId, key: ChatKey) -> String {
    format!("{}.chat.{}", profile.app_id(), key.id())
}

fn identifier(thread: &str, kind: ChatAttentionKind) -> Retained<NSString> {
    NSString::from_str(&format!("{thread}.{}", kind_name(kind)))
}

fn kind_name(kind: ChatAttentionKind) -> &'static str {
    match kind {
        ChatAttentionKind::Finished => "finished",
        ChatAttentionKind::ActionRequired => "actionRequired",
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Profile;
    use objc2::rc::autoreleasepool;
    use std::path::Path;

    const SESSION: &str = "4d875277-c3ce-427d-bfd4-7cffdb7d83c9";

    fn target(profile: ProfileId, machine: &str) -> ChatTarget {
        Activation {
            session_id: SESSION.into(),
            server_id: machine.into(),
        }
        .scoped(profile)
        .unwrap()
    }

    #[test]
    fn clear_matches_both_kinds_but_never_another_machine_profile_or_test() {
        autoreleasepool(|_| {
            let profile = Profile::new(Path::new("/profiles/one")).id;
            let other = Profile::new(Path::new("/profiles/two")).id;
            let chat = target(profile, "machine-1");
            let peer = target(profile, "machine-2");
            let ids = chat_identifiers(
                profile,
                profile.chat("machine-1", &SESSION.to_uppercase()).unwrap(),
            );
            let mut banner = Banner::chat(ChatAttentionKind::Finished, "Fix search".into(), None);
            let finished = build(profile, &banner, Some(&chat), None);
            banner.kind = ChatAttentionKind::ActionRequired;
            let action = build(profile, &banner, Some(&chat), None);
            let sibling = build(profile, &banner, Some(&peer), None);
            let foreign = build(other, &banner, Some(&target(other, "machine-1")), None);
            let test = build(profile, &banner, None, None);

            assert_eq!(ids.count(), 2);
            assert_ne!(finished.identifier(), action.identifier());
            assert!(ids.containsObject(&finished.identifier()));
            assert!(ids.containsObject(&action.identifier()));
            assert_eq!(
                finished.content().threadIdentifier(),
                action.content().threadIdentifier()
            );
            for excluded in [&sibling, &foreign, &test] {
                assert!(!ids.containsObject(&excluded.identifier()));
                assert_ne!(
                    excluded.content().threadIdentifier(),
                    action.content().threadIdentifier()
                );
                assert_ne!(
                    excluded.content().targetContentIdentifier(),
                    action.content().targetContentIdentifier()
                );
            }
            assert!(finished.content().sound().is_none());
            assert_eq!(
                destination(profile, &action),
                Some(Destination::Chat(chat.activation))
            );
            assert_eq!(
                destination(profile, &sibling),
                Some(Destination::Chat(peer.activation))
            );
            assert_eq!(destination(profile, &foreign), None);
            assert_eq!(destination(profile, &test), Some(Destination::Test));
            assert_eq!(destination(other, &test), None);
            assert!(owned_identifier(profile, &test).is_some());
            assert!(owned_identifier(profile, &action).is_some());
            assert!(owned_identifier(profile, &foreign).is_none());
        });
    }

    #[test]
    fn legacy_and_mismatched_identifiers_cannot_dispatch_or_be_removed_during_reset() {
        autoreleasepool(|_| {
            let profile = Profile::new(Path::new("/profiles/one")).id;
            let chat = target(profile, "machine-1");
            let banner = Banner::chat(ChatAttentionKind::Finished, String::new(), None);
            let request = build(profile, &banner, Some(&chat), None);
            let peer = build(profile, &banner, Some(&target(profile, "machine-2")), None);
            let swift = NSString::from_str(&format!("codevisor.chat.{SESSION}.finished"));
            let test = build(profile, &banner, None, None);
            for id in [swift, peer.identifier(), test.identifier()] {
                let wrong = UNNotificationRequest::requestWithIdentifier_content_trigger(
                    &id,
                    &request.content(),
                    None,
                );
                assert!(destination(profile, &wrong).is_none());
                assert!(owned_identifier(profile, &wrong).is_none());
            }
        });
    }
}
