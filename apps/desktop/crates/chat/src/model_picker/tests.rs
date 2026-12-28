use super::{preferences::Saved, results::Results, *};
use crate::{config::Configuration, navigation::Move, session::Detail};
use serde_json::json;

mod status;

fn large_catalog() -> Catalog {
    let models: Vec<_> = (0..300)
        .map(|i| json!({"name":format!("Model {i}"),"value":format!("family/{i}")}))
        .collect();
    serde_json::from_value(json!({"harnesses":[
        {"harness":{"id":"first","name":"Studio","enabled":true},"configOptions":[
            {"id":"model","name":"Model","currentValue":"family/0","options":models}]},
        {"harness":{"id":"second","name":"Studio","enabled":true},"configOptions":[
            {"id":"model","name":"Model","currentValue":"family/299","options":[{"name":"Other","value":"family/299"}]}]}
    ]})).unwrap()
}

#[test]
fn large_menus_filter_past_the_visible_rows_and_group_by_harness_identity() {
    let catalog = large_catalog();
    let mut results = Results::new(catalog.model_menu(None), &Saved::default());
    assert_eq!(results.visible.len(), 301);
    assert_eq!(results.full_heading_count, 2);
    results.search("family/299");
    assert_eq!(results.active().unwrap().title, "Model 299");
    assert_eq!(results.heading(1), Some("Studio"));
    results.navigate(Move::Down);
    assert_eq!(results.active().unwrap().title, "Other");
    results.search("first family/299");
    assert_eq!(results.visible.len(), 1);
    assert_eq!(results.full_heading_count, 2);
    assert_eq!(results.active().unwrap().title, "Model 299");
}

#[cfg(feature = "ui-frames")]
#[test]
fn model_frames_wait_for_layout_and_reveal_the_checked_row_without_reordering() {
    use gpui::{App, TestAppContext, Window};

    let catalog = large_catalog();
    let selected = catalog
        .find(&("first".into(), "family/150".into()))
        .unwrap();
    let menu = catalog.model_menu(None);
    let mut app = TestAppContext::single();
    app.update(gpui_component::init);
    let (picker, cx) = app.add_window_view(move |window, cx| {
        let picker = ModelPicker::new(menu, window, cx);
        assert!(!picker.prepare_models_frame(None, window, cx).unwrap());
        picker
    });
    let prepare = |window: &Window, cx: &App| {
        picker
            .read(cx)
            .prepare_models_frame(Some(&selected), window, cx)
    };

    cx.update(|window, cx| {
        window.draw(cx).clear(cx);
        let view = picker.read(cx);
        assert!(view.prepare_models_frame(None, window, cx).unwrap());
        assert!(prepare(window, cx).is_err());
        picker.update(cx, |picker, cx| {
            picker.update_menu(catalog.model_menu(Some(&selected)), cx);
        });
    });
    cx.update(|window, cx| {
        window.draw(cx).clear(cx);
        assert!(!prepare(window, cx).unwrap());
        window.refresh();
        window.draw(cx).clear(cx);
        assert!(prepare(window, cx).unwrap());
        let view = picker.read(cx);
        assert_eq!(view.results.row(0).unwrap().title, "Model 0");
        assert_eq!(view.results.action(150), Some(PickerEvent::Dismiss));
    });
}

#[cfg(feature = "ui-frames")]
#[test]
fn an_empty_models_frame_requires_a_rendered_chooser_and_successful_discovery() {
    use gpui::{Task, TestAppContext};

    let mut app = TestAppContext::single();
    app.update(gpui_component::init);
    let (picker, cx) = app.add_window_view(|window, cx| {
        let picker = ModelPicker::new(Catalog::default().model_menu(None), window, cx);
        assert!(!picker.prepare_models_frame(None, window, cx).unwrap());
        picker
    });
    cx.update(|window, cx| {
        window.draw(cx).clear(cx);
        assert!(
            picker
                .read(cx)
                .prepare_models_frame(None, window, cx)
                .unwrap()
        );
        picker.update(cx, |picker, cx| {
            picker.load_alternatives(Task::ready(()), cx)
        });
        assert!(
            !picker
                .read(cx)
                .prepare_models_frame(None, window, cx)
                .unwrap()
        );
        picker.update(cx, |picker, cx| picker.finish_discovery(true, cx));
        assert!(
            picker
                .read(cx)
                .prepare_models_frame(None, window, cx)
                .is_err()
        );
    });
}

#[test]
fn parameters_filter_by_value_and_category_and_modes_have_their_own_menu() {
    let mut options:Vec<crate::Setting> = serde_json::from_value(json!([
        {"id":"model","name":"Model","currentValue":"m","options":[{"value":"m","name":"M"}]},
        {"id":"mode","name":"Mode","currentValue":"build","options":[{"value":"plan","name":"Plan"}]},
        {"id":"style","name":"Style","category":"model_config","currentValue":"terse","options":[{"value":"terse","name":"Brief"}]},
        {"id":"speed","name":"Speed","currentValue":"standard","options":[{"value":"standard","name":"Standard"}]},
        {"id":"tokens","name":"Reasoning","category":"thought_level","currentValue":"medium",
         "options":[{"value":"medium","name":"Medium"},{"value":"xhigh","name":"Extra High"},{"value":"xhigh","name":"Extra High"}]},
        {"id":"none","name":"Empty","currentValue":"","options":[]}
    ])).unwrap();
    apply_selections(&mut options, &mut Default::default());
    assert_eq!(
        parameter_summary(&options).as_deref(),
        Some("Medium · Brief")
    );
    let menu = PickerMenu::settings(PickerKind::Parameters, &options);
    let mut results = Results::new(menu, &Saved::default());
    assert_eq!(results.visible.len(), 4);
    assert_eq!(results.heading(0), Some("Reasoning"));
    assert_eq!(results.heading(2), Some("Speed"));
    assert_eq!(results.heading(3), Some("Style"));
    assert!(!results.has_footer());
    results.search("thought_level xhigh");
    assert_eq!(
        results.action(0),
        Some(PickerEvent::Setting {
            id: "tokens".into(),
            value: "xhigh".into()
        })
    );
    results.search("plan");
    assert!(results.index().is_none());
    let modes = PickerMenu::settings(PickerKind::Modes, &options);
    let results = Results::new(modes, &Saved::default());
    assert_eq!(results.visible.len(), 1);
    assert_eq!(
        results.action(0),
        Some(PickerEvent::Setting {
            id: "mode".into(),
            value: "plan".into()
        })
    );
}

#[test]
fn parameters_and_modes_keep_subtitles_and_search_recent_as_literal_text() {
    for (kind, id) in [
        (PickerKind::Parameters, "style"),
        (PickerKind::Modes, "mode"),
    ] {
        let options: Vec<crate::Setting> = serde_json::from_value(json!([{
            "id":id, "name":"Options", "currentValue":"plain", "options":[
                {"name":"Plain","value":"plain"},
                {"name":"Custom","value":"is:recent","group":"Advanced"}]
        }]))
        .unwrap();
        let mut results = Results::new(PickerMenu::settings(kind, &options), &Saved::default());
        results.search("is:recent");
        assert_eq!(results.visible.len(), 1);
        assert_eq!(results.active().unwrap().title, "Custom");
        assert_eq!(results.active().unwrap().subtitle(), Some("Advanced"));
    }
}

fn catalog() -> Catalog {
    serde_json::from_value(json!({"harnesses":[
        {"harness":{"id":"agent","name":"Studio","enabled":true,
            "auth":{"activeAccountId":"team","accounts":[
                {"id":"team","label":"Équipe","isActive":true},{"id":"local","label":"Personal"}]}},
         "configOptions":[{"category":"model","id":"agent-model","name":"Model","currentValue":"family/a",
            "options":[{"group":"provider","name":"Café","options":[
                {"name":"Alpha","value":"family/a"},{"name":"Beta","value":"family/b"}]},
                {"group":"second","name":"West","options":[{"name":"Beta","value":"family/b"}]}]}]},
        {"harness":{"id":"other","name":"Other","enabled":true},"configOptions":[
            {"id":"model","name":"Model","currentValue":"family/a","options":[
                {"name":"Alpha","value":"family/a"},{"name":"Gamma","value":"family/c"}]}]},
        {"harness":{"id":"login","name":"Remote","enabled":false,"desiredEnabled":true,
            "readiness":{"state":"ready"},"auth":{"state":"expired"}}},
        {"harness":{"id":"off","name":"Disabled","enabled":false,"desiredEnabled":false,
            "auth":{"state":"unauthenticated"}}},
        {"harness":{"id":"missing","name":"Missing","enabled":false,"desiredEnabled":true,
            "readiness":{"state":"unavailable"}}}
    ]})).unwrap()
}

fn history() -> Saved {
    serde_json::from_value(json!({
        "composer.favoriteModels":[{"harnessID":"other","modelValue":"family/c"}],
        "composer.recentModels":[
            {"harnessID":"other","modelValue":"family/a"},
            {"harnessID":"agent","modelValue":"family/b"},
            {"harnessID":"other","modelValue":"family/c"},
            {"harnessID":"gone","modelValue":"family/b"}]
    }))
    .unwrap()
}

#[test]
fn searches_all_groups_by_model_id_provider_harness_and_account_with_sign_in_and_management() {
    let mut results = Results::new(catalog().model_menu(None), &Saved::default());
    assert_eq!(results.index(), None);
    assert_eq!(results.visible.len(), 5);
    results.search("  CAFE   family/B equipe Agent  ");
    assert_eq!(results.visible.len(), 1);
    assert_eq!(results.heading(0), Some("Studio"));
    let model = results.active().unwrap();
    assert_eq!(model.title, "Beta");
    assert_eq!(model.detail, "Café");
    assert_eq!(model.subtitle(), None);
    assert_eq!(model.accessible_label(), "Beta, Studio, Café");
    assert!(
        matches!(results.action(0), Some(PickerEvent::Model(model)) if model.field.as_deref()==Some("agent-model") && model.value=="family/b")
    );
    results.search("Remote");
    assert_eq!(results.heading(0), Some("Remote"));
    assert!(!results.divider(0));
    assert_eq!(
        results.action(0),
        Some(PickerEvent::Manage(Some("login".into())))
    );
    results.search("unmatched");
    assert!(results.visible.is_empty());
    assert_eq!(results.action(0), Some(PickerEvent::Manage(None)));
    results.search(" ");
    assert_eq!(results.index(), None);
}

#[test]
fn managed_models_keep_search_and_selection_but_no_sign_in_or_manage_action() {
    let menu = catalog().model_menu(None).for_managed_harness("agent");
    let mut results = Results::new(menu, &history());
    assert!(!results.has_footer());
    results.search("is:recent");
    assert_eq!(results.visible.len(), 1);
    assert_eq!(results.active().unwrap().title, "Beta");
    results.search("family/b");
    assert!(matches!(results.action(0), Some(PickerEvent::Model(..))));
    results.search("family/a");
    assert_eq!(results.visible.len(), 1);
    assert!(
        matches!(results.action(0), Some(PickerEvent::Model(model)) if model.harness == "agent")
    );
    results.search("family/c");
    assert!(results.visible.is_empty());
    results.search("Remote");
    assert!(results.visible.is_empty());
    assert_eq!(results.action(0), None);
    results.navigate(Move::Down);
    assert!(results.index().is_none());
}

#[test]
fn existing_chat_limits_harness_and_uses_the_sessions_account_and_live_offerings() {
    let mut catalog = catalog();
    let detail: Detail = serde_json::from_value(json!({
        "session":{"harnessId":"agent","harnessAccountId":"local","agentSessionId":"active"},
        "eventCursor":1, "promptQueue":[], "stateUpdates":[
            {"sessionUpdate":"config_option_update","configOptions":[
                {"id":"agent-model","name":"Model","category":"model","currentValue":"private",
                 "options":[{"name":"Pinned","value":"private"}]}]}]
    }))
    .unwrap();
    let config = Configuration::resolve(&detail, catalog.capability("agent"));
    let menu = catalog.chat_menu(ActiveHarness {
        id: "agent",
        account: detail.session.harness_account_id.as_deref(),
        config: &config,
        can_switch: detail.fresh(),
    });
    let mut results = Results::new(menu, &Saved::default());
    assert_eq!(results.visible.len(), 1);
    assert_eq!(results.heading(0), Some("Studio"));
    assert_eq!(results.row(0).unwrap().title, "Pinned");
    assert_eq!(results.action(0), Some(PickerEvent::Dismiss));
    results.search("Personal");
    assert_eq!(results.visible.len(), 1);
    assert_eq!(results.heading(0), Some("Studio"));
    results.search("équipe");
    assert!(results.visible.is_empty());
    catalog.refresh(serde_json::from_value(json!({"harnesses":[
        {"harness":{"id":"agent","name":"Studio","enabled":false,"desiredEnabled":true,
         "auth":{"activeAccountId":"team","state":"expired","accounts":[{"id":"local","label":"Personal"}]}}}
    ]})).unwrap());
    let pinned = Configuration::resolve(&detail, catalog.capability("agent"));
    let menu = catalog.chat_menu(ActiveHarness {
        id: "agent",
        account: Some("local"),
        config: &pinned,
        can_switch: false,
    });
    assert_eq!(menu.rows.len(), 1);
    assert_eq!(menu.rows[0].title, "Pinned");
    assert_eq!(menu.rows[0].group, "Studio");
    assert!(matches!(
        catalog.model_menu(None).rows[0].action,
        PickerEvent::Manage(Some(_))
    ));
}

#[test]
fn untitled_favorites_follow_saved_order_and_keep_the_keyboard_target() {
    let catalog = catalog();
    let selected = catalog.find(&("agent".into(), "family/a".into())).unwrap();
    let mut prefs: Saved = serde_json::from_value(json!({
        "composer.favoriteModels":[
            {"harnessID":"other","modelValue":"family/a"},
            {"harnessID":"agent","modelValue":"family/b"},
            {"harnessID":"other","modelValue":"family/a"},
            {"harnessID":"gone","modelValue":"family/b"}],
        "composer.recentModels":[
            {"harnessID":"agent","modelValue":"family/b"},
            {"harnessID":"agent","modelValue":"family/a"}]
    }))
    .unwrap();
    let mut results = Results::new(catalog.model_menu(Some(&selected)), &prefs);
    assert_eq!(results.visible.len(), 5);
    assert_eq!(results.heading(0), None);
    assert_eq!(results.heading(1), None);
    assert!(!results.divider(1));
    assert!(results.divider(2));
    assert_eq!(results.heading(2), Some("Studio"));
    assert_eq!(results.heading(3), Some("Other"));
    assert_eq!(results.heading(4), Some("Remote"));
    assert_eq!(results.list_height(), gpui::px(234.));
    assert_eq!(results.action(2), Some(PickerEvent::Dismiss));
    assert_eq!(results.row(0).unwrap().group, "Other");
    results.hover(1, true);
    let favorite = results.active().unwrap();
    assert_eq!(favorite.subtitle(), None);
    assert_eq!(favorite.accessible_label(), "Beta, Studio, Café");
    results.hover(1, false);
    assert_eq!(results.index(), None);
    results.navigate(Move::First);
    results.tab(false);
    assert!(results.star_focused);
    results.tab(true);
    assert!(!results.star_focused);
    let removed = results.active().unwrap().key.as_ref().unwrap();
    prefs.favorites.retain(|key| key != removed);
    results.refresh(None, &prefs);
    assert_eq!(results.index(), Some(2));
    let mut refreshed = catalog.model_menu(Some(&selected));
    if let PickerEvent::Model(model) = &mut refreshed.rows[2].action {
        model.name = "Alpha renamed".into();
    }
    results.refresh(Some(refreshed), &prefs);
    assert_eq!(results.index(), Some(2));
    results.navigate(Move::Last);
    assert!(results.footer_active());
    results.navigate(Move::Down);
    assert!(results.footer_active());
    results.navigate(Move::Up);
    assert!(!results.footer_active());
}

#[test]
fn browsing_and_searching_keep_recent_models_in_harness_order() {
    let catalog = catalog();
    let recent = catalog.find(&("other".into(), "family/a".into())).unwrap();
    let mut prefs = history();
    prefs.favorites.clear();
    let mut results = Results::new(catalog.model_menu(Some(&recent)), &prefs);
    assert_eq!(results.heading(0), Some("Studio"));
    assert_eq!(results.heading(2), Some("Other"));
    assert_eq!(results.action(2), Some(PickerEvent::Dismiss));
    results.search("family/a");
    assert_eq!(results.heading(0), Some("Studio"));
    assert_eq!(results.heading(1), Some("Other"));
    assert_eq!(results.visible.len(), 2);
    assert!(
        matches!(results.action(0), Some(PickerEvent::Model(choice)) if choice.harness=="agent")
    );
    results.navigate(Move::Down);
    results.refresh(Some(catalog.model_menu(Some(&recent))), &prefs);
    assert_eq!(
        results.action(results.index().unwrap()),
        Some(PickerEvent::Dismiss)
    );
    results.search("Alpha");
    assert_eq!(results.index(), Some(0));
    results.search("  ");
    assert_eq!(results.heading(0), Some("Studio"));
    assert_eq!(results.action(2), Some(PickerEvent::Dismiss));
    assert_eq!(results.index(), None);
}

#[test]
fn search_keeps_favorites_first_and_recent_models_in_their_own_groups() {
    let mut results = Results::new(catalog().model_menu(None), &history());
    results.search("family/");
    assert_eq!(results.visible.len(), 4);
    assert_eq!(results.heading(0), None);
    assert_eq!(results.active().unwrap().title, "Gamma");
    assert_eq!(results.heading(1), Some("Studio"));
    assert_eq!(results.heading(2), None);
    assert_eq!(results.row(2).unwrap().title, "Beta");
    assert_eq!(results.heading(3), Some("Other"));
}

#[test]
fn recent_filter_intersects_saved_keys_with_other_words_without_reordering() {
    let mut prefs = history();
    let mut results = Results::new(catalog().model_menu(None), &prefs);
    results.search("is:recent");
    assert_eq!(results.visible.len(), 3);
    assert_eq!(results.active().unwrap().title, "Gamma");
    assert_eq!(results.heading(0), None);
    assert!(results.divider(1));
    assert_eq!(results.heading(1), Some("Studio"));
    assert_eq!(results.heading(2), Some("Other"));
    results.search("  equipe  IS:Recent  cafe ");
    assert_eq!(results.visible.len(), 1);
    assert_eq!(results.active().unwrap().title, "Beta");
    assert_eq!(results.heading(0), Some("Studio"));
    assert!(!results.divider(0));
    assert_eq!(results.list_height(), gpui::px(234.));
    results.search("is:recently");
    assert!(results.visible.is_empty());
    results.search("is:recent");
    prefs.recent.clear();
    results.refresh(None, &prefs);
    assert!(results.visible.is_empty());
    assert_eq!(results.index(), None);
    assert_eq!(results.action(0), Some(PickerEvent::Manage(None)));
}

#[test]
fn a_section_without_a_label_still_has_a_divider_after_favorites() {
    let mut catalog = catalog();
    catalog.harnesses[1].harness.name.clear();
    let menu = catalog.model_menu(None).for_managed_harness("other");
    let mut prefs = history();
    let mut results = Results::new(menu, &prefs);
    assert_eq!(results.list_height(), gpui::px(59.));
    assert!(results.divider(1));
    assert_eq!(results.heading(1), None);
    prefs.favorites.clone_from(&prefs.recent);
    results.refresh(None, &prefs);
    assert_eq!(results.list_height(), gpui::px(48.));
    assert!(!results.divider(1));
}

#[test]
fn empty_and_failed_inspections_do_not_offer_fake_defaults_or_carry_models_across_accounts() {
    let mut catalog = catalog();
    let failed = |account: &str| {
        serde_json::from_value(json!({"harnesses":[
            {"harness":{"id":"agent","enabled":true,"auth":{"activeAccountId":account}},
             "inspectionFailed":true,"configOptions":[]}
        ]}))
        .unwrap()
    };
    assert!(catalog.stale());
    catalog.refresh(failed("team"));
    assert!(!catalog.stale());
    catalog.invalidate();
    assert!(catalog.stale());
    assert!(catalog.find(&("agent".into(), "family/a".into())).is_some());
    catalog.refresh(failed("local"));
    assert!(!catalog.has_models());
    assert!(catalog.model_menu(None).rows.is_empty());
}

#[test]
fn searching_during_discovery_never_treats_management_as_a_match() {
    let mut partial = catalog();
    partial.harnesses.truncate(1);
    let prefs = Saved::default();
    let mut results = Results::new(partial.model_menu(None), &prefs);
    results.search("Gamma");
    assert!(results.visible.is_empty());
    assert_eq!(results.index(), None);
    results.refresh(Some(catalog().model_menu(None)), &prefs);
    assert_eq!(results.visible.len(), 1);
    assert_eq!(results.active().unwrap().title, "Gamma");
    results.navigate(Move::Last);
    assert!(results.footer_active());
}
