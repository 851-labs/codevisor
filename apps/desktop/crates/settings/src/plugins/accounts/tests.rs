use super::*;

fn accounts(spec: Value) -> Accounts {
    Accounts {
        spec: Some(serde_json::from_value(spec).unwrap()),
        roster: Some(Roster { accounts: vec![] }),
    }
}

#[test]
fn visiting_an_empty_plugin_offers_setup_without_starting_oauth() {
    let direct = accounts(json!({"label":"Test", "fields":[], "oauth":{"provider":"example"}}));
    assert!(direct.setup("server", false).is_none());
    assert!(direct.setup("server", true).is_some());
    let mut guided = accounts(
        json!({"label":"Test", "fields":[], "guide":{"title":"Set up","summary":"Connect"}}),
    );
    assert!(guided.setup("server", false).is_some());
    guided.roster = None;
    assert!(guided.setup("server", false).is_none());
    let fields = accounts(
        json!({"label":"Test", "fields":[{"label":"Value","key":"name","type":"string"}]}),
    );
    assert!(fields.setup("server", false).is_some());
}

#[test]
fn existing_accounts_do_not_reopen_the_editor() {
    let mut accounts = accounts(json!({"label":"Test", "fields":[]}));
    accounts.roster = Some(serde_json::from_value(json!({"accounts":[{
        "plugin":"example", "id":"one", "values":{}, "secretsSet":[], "method":"fields", "status":"ok"
    }]})).unwrap());
    assert!(accounts.setup("server", false).is_none());
    assert!(accounts.setup("server", true).is_none());
}
