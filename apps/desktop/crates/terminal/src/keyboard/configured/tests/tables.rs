use super::sequence::{configured, step};
use super::*;

#[test]
fn tables_preserve_names_across_overlays_and_clear_their_own_shortcuts() {
    let mut settings = Settings::parse(
        "keybind = ctrl+g=activate_key_table:Nav\nkeybind=Nav/n=text:upper\nkeybind=nav/n=text:lower",
    );
    assert_eq!(settings.bindings.len(), 3);
    settings.overlay("keybind=Nav/\nkeybind=nav/f1=select_all");
    assert_eq!(settings.bindings.len(), 3);
    settings.overlay("keybind=nav/");
    assert_eq!(settings.bindings.len(), 1);
    settings.overlay("keybind=clear");
    assert_eq!(settings.bindings.len(), 0);
}

#[test]
fn a_chain_changes_the_most_recent_binding_and_unsupported_actions_break_the_chain() {
    let mut bindings = Bindings::default();
    bindings.apply("a=text:test");
    let before = bindings.clone();
    bindings.apply("chain=scroll_to_top");
    assert_ne!(
        bindings.resolve(&down("a->a"), false, true),
        before.resolve(&down("a->a"), false, true)
    );
    let chained = bindings.clone();
    bindings.apply("b=new_window");
    bindings.apply("chain=text:wrong");
    assert_eq!(
        bindings.resolve(&down("a->a"), false, true),
        chained.resolve(&down("a->a"), false, true)
    );
    assert_eq!(bindings.len(), 1);
}

#[test]
fn unconsumed_can_be_combined_with_performable_in_either_order() {
    for flags in ["unconsumed:performable:", "performable:unconsumed:"] {
        let mut bindings = Bindings::default();
        bindings.apply(&format!("{flags}ctrl+a=copy_to_clipboard"));
        assert!(bindings.resolve(&down("ctrl-a"), false, true).is_none());
        assert!(bindings.resolve(&down("ctrl-a"), true, true).is_some());
    }
}

fn execute(
    keys: &mut Keyboard,
    bindings: &Bindings,
    key: &'static str,
) -> (Option<String>, Vec<Action>) {
    let (flush, action) = step(keys, bindings, key);
    let actions = action.map(Action::into_actions).unwrap_or_default();
    for action in &actions {
        if let Action::Table(table) = action {
            keys.tables.run(table.clone(), bindings);
        }
    }
    (flush, actions)
}

fn output(text: &str) -> Vec<Action> {
    vec![Action::Send(text.into())]
}

#[test]
fn nested_tables_resolve_from_inside_out_with_repeated_activation_guarded() {
    let bindings = configured(&[
        "ctrl+g=activate_key_table:first",
        "x=text:base",
        "q=text:fallback",
        "first/x=text:outer",
        "first/b=activate_key_table:second",
        "first/escape=deactivate_key_table",
        "second/x=text:inner",
        "second/c=deactivate_all_key_tables",
    ]);
    let mut keys = Keyboard::default();
    for key in ["ctrl-g", "ctrl-g", "b->b", "b->b"] {
        execute(&mut keys, &bindings, key);
    }
    assert_eq!(execute(&mut keys, &bindings, "x->x").1, output("inner"));
    assert_eq!(execute(&mut keys, &bindings, "q->q").1, output("fallback"));
    execute(&mut keys, &bindings, "escape");
    assert_eq!(execute(&mut keys, &bindings, "x->x").1, output("outer"));
    execute(&mut keys, &bindings, "b->b");
    execute(&mut keys, &bindings, "c->c");
    assert_eq!(execute(&mut keys, &bindings, "x->x").1, output("base"));
}

#[test]
fn one_shot_survives_unrelated_root_keys_but_exits_before_running_a_nested_sequence() {
    let bindings = configured(&[
        "ctrl+g=activate_key_table_once:mode",
        "n=text:base",
        "mode/j>k=text:success",
        "mode/n=text:one",
    ]);
    let mut keys = Keyboard::default();
    execute(&mut keys, &bindings, "ctrl-g");
    assert!(execute(&mut keys, &bindings, "z->z").1.is_empty());
    assert_eq!(execute(&mut keys, &bindings, "n->n").1, output("one"));
    assert_eq!(execute(&mut keys, &bindings, "n->n").1, output("base"));
    execute(&mut keys, &bindings, "ctrl-g");
    execute(&mut keys, &bindings, "j->j");
    assert_eq!(execute(&mut keys, &bindings, "k->k").1, output("success"));
    assert_eq!(execute(&mut keys, &bindings, "n->n").1, output("base"));
}

#[test]
fn table_sequence_chains_run_in_order_and_override_only_their_own_leaf() {
    let bindings = configured(&[
        "ctrl+g=activate_key_table:Nav",
        "Nav/d>p=text:one",
        "chain=text:two",
        "chain=deactivate_key_table",
        "Nav/d>q=text:other",
        "Nav/catch_all=ignore",
        "d=text:base",
    ]);
    let mut keys = Keyboard::default();
    execute(&mut keys, &bindings, "ctrl-g");
    execute(&mut keys, &bindings, "d->d");
    assert_eq!(
        execute(&mut keys, &bindings, "x->x"),
        (None, vec![Action::Ignore])
    );
    execute(&mut keys, &bindings, "d->d");
    assert_eq!(execute(&mut keys, &bindings, "q->q").1, output("other"));
    execute(&mut keys, &bindings, "d->d");
    assert_eq!(
        execute(&mut keys, &bindings, "p->p").1,
        vec![Action::Send("onetwo".into()), Action::Table(Table::Pop)]
    );
    assert_eq!(execute(&mut keys, &bindings, "d->d").1, output("base"));
}

#[test]
fn passthrough_releases_captured_input_even_for_sequences_and_respects_ignore() {
    let bindings = configured(&[
        "unconsumed:q>b=text:x",
        "chain=text:y",
        "unconsumed:q>c=ignore",
        "unconsumed:ctrl+g=scroll_to_bottom",
    ]);
    let mut keys = Keyboard::default();
    step(&mut keys, &bindings, "q->q");
    let (flush, action) = step(&mut keys, &bindings, "b->b");
    assert_eq!(flush.as_deref(), Some("q"));
    let action = action.unwrap();
    assert!(action.forwards());
    assert_eq!(action.into_actions(), output("xy"));
    step(&mut keys, &bindings, "q->q");
    let (flush, action) = step(&mut keys, &bindings, "c->c");
    assert!(flush.is_none() && !action.unwrap().forwards());
    assert!(step(&mut keys, &bindings, "ctrl-g").1.unwrap().forwards());
}

#[test]
fn tables_are_local_and_survive_focus_changes_but_never_a_config_or_connection_reset() {
    let bindings = configured(&[
        "f1=activate_key_table:Select",
        "Select/a=select_all",
        "Select/q>b=clear_screen",
        "a=text:base",
    ]);
    let mut keys = Keyboard::default();
    execute(&mut keys, &bindings, "f1");
    execute(&mut keys, &bindings, "q->q");
    keys.lose_focus();
    assert!(execute(&mut keys, &bindings, "b->b").1.is_empty());
    assert_eq!(
        execute(&mut Keyboard::default(), &bindings, "a->a").1,
        output("base")
    );
    assert_eq!(
        execute(&mut keys, &bindings, "a->a").1,
        vec![Action::SelectAll]
    );
    keys.reset_bindings();
    assert_eq!(execute(&mut keys, &bindings, "a->a").1, output("base"));
}

#[test]
fn slashes_in_keys_sequences_and_text_are_distinct_from_table_names() {
    let bindings = configured(&[
        "ctrl+/=activate_key_table:mode",
        "/=text:/home",
        "mode//=text:other/",
        "mode/a>/=text:file/",
    ]);
    assert_eq!(bindings.tables.len(), 1);
    assert_eq!(bindings.root.len(), 2);
    assert_eq!(bindings.tables["mode"].len(), 2);
    let mut keys = Keyboard::default();
    assert_eq!(execute(&mut keys, &bindings, "/->/").1, output("/home"));
    execute(&mut keys, &bindings, "ctrl-/");
    assert_eq!(execute(&mut keys, &bindings, "/->/").1, output("other/"));
    execute(&mut keys, &bindings, "a->a");
    assert_eq!(execute(&mut keys, &bindings, "/->/").1, output("file/"));
}

#[test]
fn performable_chains_require_one_available_action_and_count_stack_capacity() {
    let bindings = configured(&[
        "performable:f1=activate_key_table:a",
        "performable:f2=activate_key_table:b",
        "performable:f3=activate_key_table:absent",
        "performable:f4=copy_to_clipboard",
        "chain=deactivate_key_table",
        "a/",
        "b/",
    ]);
    let mut keys = Keyboard::default();
    assert!(execute(&mut keys, &bindings, "f4").1.is_empty());
    assert!(execute(&mut keys, &bindings, "f3").1.is_empty());
    for key in ["f1", "f2"].into_iter().cycle().take(8) {
        assert_eq!(execute(&mut keys, &bindings, key).1.len(), 1);
        assert!(execute(&mut keys, &bindings, key).1.is_empty());
    }
    assert!(execute(&mut keys, &bindings, "f1").1.is_empty());
    assert_eq!(execute(&mut keys, &bindings, "f4").1.len(), 2);
    assert_eq!(execute(&mut keys, &bindings, "f2").1.len(), 1);
}

#[test]
fn contiguous_text_is_confirmed_together_and_invalid_chains_never_extend_a_previous_action() {
    let bindings = configured(&[
        "ctrl+x=text:echo",
        r"chain=text:\x0A",
        "chain=unbind",
        "chain=text:unsafe",
        "ctrl+y=text:alone",
        "Nav/chain=text:bad",
        "chain=text:unexpected",
        "unconsumed:unconsumed:ctrl+z=select_all",
    ]);
    let mut keys = Keyboard::default();
    assert_eq!(execute(&mut keys, &bindings, "ctrl-x").1, output("echo\n"));
    assert_eq!(execute(&mut keys, &bindings, "ctrl-y").1, output("alone"));
    assert!(execute(&mut keys, &bindings, "ctrl-z").1.is_empty());
}

#[test]
fn table_and_chain_limits_bound_config_growth_and_are_shared_with_root_keys() {
    let mut bindings = Bindings::default();
    for i in 0..150 {
        bindings.apply(&format!("m{i}/"));
    }
    assert_eq!(bindings.tables.len(), 128);
    for i in 0..MAX_BINDINGS + 1 {
        let key = char::from_u32(0x4e00 + i as u32).unwrap();
        bindings.apply(&format!("m{}/ctrl+{key}=ignore", i % 2));
    }
    bindings.apply("ctrl+z=ignore");
    assert_eq!(bindings.len(), MAX_BINDINGS);
    assert_eq!(bindings.root.len(), 0);
    bindings.apply("m1/");
    bindings.apply("ctrl+x=text:p");
    for _ in 0..64 {
        bindings.apply("chain=text:p");
    }
    let mut keys = Keyboard::default();
    assert_eq!(
        execute(&mut keys, &bindings, "ctrl-x").1,
        output(&"p".repeat(32))
    );
    bindings.apply(&format!("ctrl+y=text:{}", "z".repeat(4000)));
    bindings.apply(&format!("chain=text:{}", "z".repeat(100)));
    assert_eq!(
        execute(&mut keys, &bindings, "ctrl-y").1,
        output(&"z".repeat(4000))
    );
}
