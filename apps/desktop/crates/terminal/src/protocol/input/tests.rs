use super::*;
use crate::protocol::Size;
use serde_json::Value;

fn outbox() -> Outbox {
    let mut out = Outbox::new(Size { cols: 80, rows: 24 });
    out.ready();
    out
}

fn paste(text: &str, confirmed: bool, bracketed: bool) -> Outbound {
    Outbound::Input(Input::Paste {
        text: text.into(),
        confirmed,
        bracketed,
    })
}

fn sent(attachment: &Attachment) -> Vec<String> {
    attachment
        .messages
        .iter()
        .filter_map(|message| {
            let frame: Value = serde_json::from_str(message.to_text().unwrap()).unwrap();
            frame["data"].as_str().map(str::to_owned)
        })
        .collect()
}

#[test]
fn disabled_brackets_interrupt_multiline_and_the_return_after_it() {
    let mut out = outbox();
    out.prepare(Outbound::Input("prefix".into()), false);
    out.prepare(paste("one\ntwo", false, true), false);
    out.prepare(Outbound::Input("\r".into()), false);
    let retry = out.attach(Some(false));
    assert!(retry.interrupted);
    assert_eq!(sent(&retry), ["prefix"]);
    assert_eq!(out.offline_bytes, 0);
    assert_eq!(sent(&out.attach(Some(true))), ["prefix"]);
}

#[test]
fn unsent_pastes_are_encoded_with_current_mode_and_original_confirmation() {
    for (start, end, text, confirmed, expected) in [
        (true, false, "hello", false, "hello"),
        (true, false, "one\r\ntwo", true, "one\rtwo"),
        (false, true, "one\ntwo", true, "\x1b[200~one\ntwo\x1b[201~"),
        (
            true,
            true,
            "one\n\x1b[201~two",
            false,
            "\x1b[200~one\n[201~two\x1b[201~",
        ),
    ] {
        let mut out = outbox();
        out.prepare(paste(text, confirmed, start), false);
        let delivery = out.attach(Some(end));
        assert!(!delivery.interrupted);
        assert_eq!(sent(&delivery), [expected]);
    }
}

#[test]
fn unacknowledged_paste_is_only_replayed_verbatim_in_the_same_mode() {
    let mut out = outbox();
    let prefix = out.prepare(Outbound::Input("ab".into()), true).unwrap();
    let original = out.prepare(paste("one\ntwo", false, true), true).unwrap();
    out.prepare(Outbound::Input("\r".into()), true);
    let retry = out.attach(Some(true));
    assert_eq!(retry.messages[1], original);
    out.prepare(Outbound::Input("later".into()), false);
    let rejected = out.attach(Some(false));
    assert!(rejected.interrupted);
    assert_eq!(sent(&rejected), ["ab"]);
    assert_eq!(rejected.messages[0], prefix);
    assert_eq!(
        out.pending_bytes,
        rejected.messages.iter().map(Message::len).sum::<usize>()
    );
    assert!(!out.attach(Some(true)).interrupted);
}

#[test]
fn acknowledged_paste_does_not_block_later_keystrokes_when_the_mode_changes() {
    let mut out = outbox();
    out.prepare(paste("one\ntwo", false, true), true);
    out.acknowledge(1);
    out.prepare(Outbound::Input("ok".into()), false);
    let resumed = out.attach(Some(false));
    assert!(!resumed.interrupted);
    assert_eq!(sent(&resumed), ["ok"]);
}

#[test]
fn an_oversized_offline_paste_cannot_leave_a_lonely_return() {
    let mut out = outbox();
    out.prepare(paste(&"x".repeat(MAX_OFFLINE + 1), false, false), false);
    out.prepare(Outbound::Input("\r".into()), false);
    let attach = out.attach(Some(false));
    assert!(attach.interrupted);
    assert!(sent(&attach).is_empty());
    out.prepare(Outbound::Input("new".into()), false);
    assert_eq!(sent(&out.attach(Some(false))), ["new"]);
}

#[test]
fn evicting_an_unacknowledged_paste_blocks_replaying_its_return_alone() {
    for acknowledged in [false, true] {
        let mut out = outbox();
        let large = "x".repeat(crate::protocol::MAX_UNACKNOWLEDGED);
        out.prepare(paste(&large, false, true), true);
        out.prepare(Outbound::Input("\r".into()), true);
        if acknowledged {
            out.acknowledge(1);
        }
        let attached = out.attach(Some(true));
        assert_eq!(attached.interrupted, !acknowledged);
        if acknowledged {
            assert_eq!(sent(&attached), ["\r"]);
        } else {
            assert!(sent(&attached).is_empty());
            out.prepare(Outbound::Input("new".into()), false);
            assert_eq!(sent(&out.attach(Some(false))), ["new"]);
        }
    }
}
