use super::*;
use crate::chooser::Source;

fn catalog(host: &Host) -> Catalog {
    let providers: Vec<Provider> = serde_json::from_value(json!([
        {"id":"hosted","name":"Hosted","methods":["oauth","api_key"],"credentialType":"oauth"},
        {"id":"search","name":"Search","methods":["api_key"]},
        {"id":"unsupported","name":"Unavailable","methods":[]}
    ]))
    .unwrap();
    Catalog::validate(&Backend::Pi, &providers).unwrap();
    Catalog {
        page: AccountPage::new(host.clone(), "pi"),
        backend: Backend::Pi,
        shared: None,
        providers,
        inherited: Ok(vec![]),
    }
}

fn host_fixture() -> (HarnessRoutes, Host) {
    let client = Client::new("http://127.0.0.1:4001", None).unwrap();
    let mut routes = HarnessRoutes::default();
    routes.replace(vec![("desk".into(), client.clone())]);
    let host = routes.current(&client).unwrap();
    (routes, host)
}

#[test]
fn provider_search_keeps_configured_choices_and_excludes_unavailable_methods() {
    let (_routes, host) = host_fixture();
    let mut catalog = catalog(&host);
    let ids = || {
        catalog
            .items()
            .into_iter()
            .map(|(id, _)| id)
            .collect::<Vec<_>>()
    };
    assert_eq!(ids(), ["hosted", "search"]);
    assert_eq!(catalog.providers[0].detail(), "Signed In");
    assert_eq!(catalog.providers[1].detail(), "API Key");
    catalog.providers[1].stored = true;
    assert_eq!(catalog.providers[1].detail(), "Key configured");
    catalog.providers[1].credential_type = Some("wellknown".into());
    assert_eq!(catalog.items().len(), 1);
}

#[test]
fn a_provider_result_requires_the_active_picker_and_original_connection() {
    let (routes, host) = host_fixture();
    let catalog = catalog(&host);
    let mut account = AccountPage::new(host, "pi");
    let select = |page: &AccountPage, id| catalog.select(&Page::HarnessAccounts(page.clone()), id);
    assert!(select(&account, "search").is_none());
    account.adding_provider = true;
    account.host.name = "Unverified label".into();
    assert!(select(&account, "search").is_some());
    assert!(select(&account, "missing").is_none());
    assert!(select(&account, "unsupported").is_none());
    assert!(
        catalog
            .select(&Page::Tab(SettingsTab::Harnesses), "search")
            .is_none()
    );
    let mut machine = account.clone();
    machine.scope = Scope::Machine { profile: None };
    assert!(select(&machine, "search").is_none());
    let (_other_routes, other_host) = host_fixture();
    let mut other = AccountPage::new(other_host, "pi");
    other.adding_provider = true;
    assert!(select(&other, "search").is_none());
    drop(routes);
    assert!(select(&account, "search").is_none());
}

#[test]
fn provider_review_requires_the_exact_method_and_never_starts_it_during_selection() {
    let (_routes, host) = host_fixture();
    let catalog = catalog(&host);
    let login = Login::new(&host, &catalog, &catalog.providers[0]);
    let mut account = AccountPage::new(host, "pi");
    account.adding_provider = true;
    let choices = vec![
        (
            "oauth".into(),
            "Provider Account".into(),
            Action::new(|_, _| panic!("started OAuth")),
        ),
        (
            "api_key".into(),
            "API Key".into(),
            Action::new(|_, _| panic!("started key entry")),
        ),
    ];
    let form = sign_in(&login, &Page::HarnessAccounts(account), choices);
    assert!(form.title.contains("Hosted"));
    let review =
        |method: &str| form.action(&Values([("method".to_string(), method.to_string())].into()));
    assert!(review("oauth").is_ok());
    assert!(review("api_key").is_ok());
    assert!(review("OAuth").is_err());
    assert!(review("").is_err());
}
