use super::*;

pub(super) fn configured(keys: &[&str]) -> Bindings {
    let mut bindings = Bindings::default();
    for source in keys {
        bindings.apply(source);
    }
    bindings
}

pub(super) fn step(
    keys: &mut Keyboard,
    bindings: &Bindings,
    key: &'static str,
) -> (Option<String>, Option<Action>) {
    keys.advance(
        bindings,
        &down(key),
        false,
        true,
        TermMode::default(),
        Platform::Other,
    )
}

fn prefix(keys: &mut Keyboard, bindings: &Bindings, key: &'static str) {
    assert_eq!(step(keys, bindings, key), (None, Some(Action::Ignore)));
    assert!(keys.sequence.is_some());
}

#[test]
fn multiple_prefixes_consume_only_their_own_panes_keys() {
    let bindings = configured(&[
        "ctrl+g>n=text:short",
        "ctrl+g>d>p=text:deep",
        "n=select_all",
    ]);
    let mut a = Keyboard::default();
    let mut b = Keyboard::default();
    prefix(&mut a, &bindings, "ctrl-g");
    assert_eq!(
        step(&mut b, &bindings, "n->n"),
        (None, Some(Action::SelectAll))
    );
    prefix(&mut b, &bindings, "ctrl-g");
    prefix(&mut a, &bindings, "d->d");
    assert_eq!(
        step(&mut b, &bindings, "n->n"),
        (None, Some(Action::Send("short".into())))
    );
    assert_eq!(
        step(&mut a, &bindings, "p->p"),
        (None, Some(Action::Send("deep".into())))
    );
    assert!(a.sequence.is_none() && b.sequence.is_none());
}

#[test]
fn unmatched_sequence_flushes_the_prefix_and_bypasses_other_shortcuts() {
    let bindings = configured(&["ctrl+g>q>p=text:done", "n=select_all", "q>n=ignore"]);
    let mut keys = Keyboard::default();
    prefix(&mut keys, &bindings, "ctrl-g");
    prefix(&mut keys, &bindings, "q->q");
    assert_eq!(
        step(&mut keys, &bindings, "n->n"),
        (Some("\x07q".into()), Some(Action::Unbind))
    );
    assert!(keys.flush_sequence().is_none());
    assert_eq!(
        step(&mut keys, &bindings, "n->n"),
        (None, Some(Action::SelectAll))
    );
}

#[test]
fn ending_consumes_only_the_last_key_and_catch_all_is_last_resort() {
    let bindings = configured(&[
        "q>escape=end_key_sequence",
        "q>catch_all=ignore",
        "q>shift+catch_all=text:shift",
        "q>shift+x=text:letter",
    ]);
    let mut keys = Keyboard::default();
    for (key, expected) in [
        ("ctrl-z", Action::Ignore),
        ("shift-y->Y", Action::Send("shift".into())),
        ("shift-x->X", Action::Send("letter".into())),
    ] {
        prefix(&mut keys, &bindings, "q->q");
        assert_eq!(step(&mut keys, &bindings, key), (None, Some(expected)));
        assert!(keys.sequence.is_none());
    }
    prefix(&mut keys, &bindings, "q->q");
    assert_eq!(
        step(&mut keys, &bindings, "escape"),
        (Some("q".into()), Some(Action::Ignore))
    );
    assert!(keys.sequence.is_none());
}

#[test]
fn performable_actions_use_the_selection_at_completion() {
    let bindings = configured(&["performable:ctrl+a>c=copy_to_clipboard"]);
    let mut keys = Keyboard::default();
    prefix(&mut keys, &bindings, "ctrl-a");
    assert_eq!(
        step(&mut keys, &bindings, "c->c"),
        (Some("\x01".into()), Some(Action::Unbind))
    );
    prefix(&mut keys, &bindings, "ctrl-a");
    assert_eq!(
        keys.advance(
            &bindings,
            &down("c->c"),
            true,
            true,
            TermMode::default(),
            Platform::Other
        ),
        (None, Some(Action::Copy))
    );
}

#[test]
fn composing_and_altgr_input_do_not_activate_fallbacks_or_disappear() {
    let bindings = configured(&["q>catch_all=ignore", "q>ctrl+alt+q=text:wrong"]);
    let mut keys = Keyboard::default();
    let mut altgr = down("ctrl-alt-q->@");
    altgr.prefer_character_input = true;
    for event in [down("x"), altgr] {
        prefix(&mut keys, &bindings, "q->q");
        assert_eq!(
            keys.advance(
                &bindings,
                &event,
                false,
                true,
                TermMode::default(),
                Platform::Other
            ),
            (Some("q".into()), None)
        );
        assert!(keys.sequence.is_none());
    }
}

#[test]
fn native_option_characters_and_function_prefixes_replay_the_original_input() {
    let bindings = configured(&["alt+o>n=ignore", "f2>n=ignore"]);
    let mut keys = Keyboard::default();
    keys.advance(
        &bindings,
        &down("alt-o->ø"),
        false,
        true,
        TermMode::default(),
        Platform::Mac {
            option_as_alt: false,
        },
    );
    assert_eq!(step(&mut keys, &bindings, "z->z").0.as_deref(), Some("ø"));
    prefix(&mut keys, &bindings, "f2");
    assert_eq!(
        step(&mut keys, &bindings, "z->z").0.as_deref(),
        Some("\x1bOQ")
    );
}

#[test]
fn kitty_releases_can_precede_or_follow_a_failed_sequence_but_never_a_match() {
    let bindings = configured(&["ctrl+g>c=ignore"]);
    let mode = TermMode::REPORT_EVENT_TYPES | TermMode::REPORT_ALL_KEYS_AS_ESC;
    let press = down("ctrl-g");
    let mut keys = Keyboard::default();
    for released in [false, true] {
        for matched in [true, false] {
            keys.advance(&bindings, &press, false, true, mode, Platform::Other);
            if released {
                assert!(keys.release(&press.keystroke, mode).is_none());
            }
            let last = if matched { "c->c" } else { "z->z" };
            let (data, action) =
                keys.advance(&bindings, &down(last), false, true, mode, Platform::Other);
            if matched {
                assert_eq!((data, action), (None, Some(Action::Ignore)));
            } else {
                assert_eq!(action, Some(Action::Unbind));
                assert_eq!(
                    data.as_deref(),
                    Some(if released {
                        "\x1b[103;5u\x1b[103;5:3u"
                    } else {
                        "\x1b[103;5u"
                    })
                );
            }
            let release = keys.release(&press.keystroke, mode);
            assert_eq!(
                release.as_deref(),
                (!matched && !released).then_some("\x1b[103;5:3u")
            );
            assert!(keys.release_all(mode).is_none());
        }
    }
}

#[test]
fn blur_and_reconfiguration_discard_partial_matches_without_replay() {
    let bindings = configured(&["q>n=text:wrong"]);
    let mut keys = Keyboard::default();
    prefix(&mut keys, &bindings, "q->q");
    assert!(keys.release_all(TermMode::default()).is_none());
    assert_eq!(step(&mut keys, &bindings, "n->n"), (None, None));
    prefix(&mut keys, &bindings, "q->q");
    keys.cancel_sequence();
    assert_eq!(step(&mut keys, &bindings, "n->n"), (None, None));
}

#[test]
fn nesting_and_total_action_limits_hold_across_overrides_and_removal() {
    let mut bindings = Bindings::default();
    bindings.apply(&format!("{}n=ignore", "ctrl+x>".repeat(MAX_STEPS)));
    bindings.apply("catch_all>n=ignore");
    bindings.apply("n=end_key_sequence");
    bindings.apply("a>catch_all>n=ignore");
    assert_eq!(bindings, Bindings::default());
    bindings.apply(&format!("{}n=ignore", "ctrl+x>".repeat(MAX_STEPS - 1)));
    for i in 0..MAX_BINDINGS {
        let key = char::from_u32(0x4e00 + i as u32).unwrap();
        bindings.apply(&format!("q>{key}=ignore"));
    }
    assert_eq!(bindings.len(), MAX_BINDINGS);
    let before = bindings.clone();
    bindings.apply("q>n=ignore");
    assert_eq!(bindings, before);
    bindings.apply("q>一>n=ignore");
    assert_ne!(bindings, before);
    assert_eq!(bindings.len(), MAX_BINDINGS);
    bindings.apply("q>一>n=unbind");
    assert_eq!(bindings.len(), MAX_BINDINGS - 1);
    bindings.apply("q=ignore");
    assert_eq!(bindings.len(), 2);
}
