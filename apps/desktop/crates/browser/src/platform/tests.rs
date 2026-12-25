use super::*;

#[test]
fn normalized_plugin_paths_are_rejected_at_each_ordinary_browser_entry_point() {
    let (sender, receiver) = async_channel::unbounded();
    let events = Events {
        sender,
        plugin: None,
        password: None,
        popup: None,
        preview: None,
    };
    for url in [
        "https://site.test/v1/a/../plugins/apps/view",
        "https://site.test/v1/plugins/other/%2e%2e/panes/secret/",
        "https://site.test/v1/plugins/panes/secret/../../../../safe",
    ] {
        assert!(!events.allow(url, Frame::Main), "{url}");
        assert!(!events.allow(url, Frame::Response), "{url}");
        assert!(events.download_name(url, "file".into()).is_none());
        assert!(events.link(url).is_none());
        assert!(location::address_bar(url).is_none());
        assert_eq!(
            crate::navigation::Page::new(Some(url)).url.as_str(),
            location::HOME
        );
    }
    assert!(receiver.is_empty());
}

#[test]
fn sign_in_return_only_signals_a_plain_top_level_callback() {
    let (sender, receiver) = async_channel::unbounded();
    let events = Events {
        sender,
        plugin: None,
        password: None,
        popup: None,
        preview: None,
    };
    for frame in [Frame::Child, Frame::Response] {
        assert!(!events.allow("codevisor://signed-in", frame));
    }
    for link in [
        "codevisor://signed-in?code=secret",
        "codevisor://signed-in/#state",
        "codevisor://signed-in/extra",
        "codevisor://a@signed-in",
        "codevisor-dev-bad://signed-in",
    ] {
        assert!(!events.allow(link, Frame::Main));
    }
    assert!(receiver.is_empty());
    for frame in [Frame::Main, Frame::popup(false, false, false)] {
        assert!(!events.allow("codevisor-dev-0123456789://SIGNED-IN/", frame));
        assert!(matches!(
            receiver.try_recv(),
            Ok(Event::Route(BrowserRoute::SignInReturn))
        ));
    }
}

#[test]
fn native_downloads_cannot_import_plugin_content_or_display_credentials() {
    let (sender, _) = async_channel::unbounded();
    let events = Events {
        sender,
        plugin: None,
        password: Some(Rc::from("synthetic-password")),
        popup: None,
        preview: None,
    };
    for source in [
        "file:///tmp/test",
        "https://local.test/v1/plugins/apps/one?token=test",
        "https://example.org/%73ynthetic-password",
    ] {
        assert_eq!(events.download_name(source, "file".into()), None);
    }
    let source = "https://example.org/report?token=private-value";
    for name in [
        "%70rivate-value.csv",
        "synthetic-password",
        "http://proxy.localhost:123/",
    ] {
        assert_eq!(
            events.download_name(source, name.into()).as_deref(),
            Some("download")
        );
    }
    assert_eq!(
        events.download_name(source, "report.csv".into()).as_deref(),
        Some("report.csv")
    );
    assert_eq!(
        events
            .download_name("blob:https://example.org/test", "export.txt".into())
            .as_deref(),
        Some("export.txt")
    );
}

#[test]
fn document_results_do_not_admit_other_queries_or_reflected_proxy_credentials() {
    let (sender, receiver) = async_channel::unbounded();
    let events = Events {
        sender,
        plugin: None,
        password: Some(Rc::from("fake-credential")),
        popup: None,
        preview: None,
    };
    let result = |page: &str| {
        serde_json::json!({
            "page": page,
            "media": {"video": false, "playing": true, "pip": false},
            "icons": ["/safe.png", "https://site.test/%66ake-credential"]
        })
        .to_string()
    };
    let page = result("https://site.test/");
    events.evaluated(Query::Activity, 1, "[1]");
    events.evaluated(Query::Activity, 2, "[true, false]");
    events.evaluated(Query::Find, 3, &page);
    events.evaluated(
        Query::Document,
        4,
        &result("https://site.test/fake-credential"),
    );
    assert!(receiver.is_empty());
    events.evaluated(Query::Document, 5, &page);
    let Ok(Event::Document(5, snapshot)) = receiver.try_recv() else {
        panic!("missing document")
    };
    assert_eq!(snapshot.icons.unwrap(), ["/safe.png"]);
    events.evaluated(Query::Activity, 6, "[false]");
    assert!(matches!(receiver.try_recv(), Ok(Event::Activity(6, false))));
}

#[test]
fn session_links_are_only_routed_from_top_level_navigation() {
    let (sender, receiver) = async_channel::unbounded();
    let events = Events {
        sender,
        plugin: None,
        password: None,
        popup: None,
        preview: None,
    };
    let target = "e90e88f6-a448-4b20-a9f3-205089c3eec5";
    let url = format!("codevisor://session/{target}");
    for frame in [Frame::Child, Frame::Response] {
        assert!(!events.allow(&url, frame));
        assert!(receiver.is_empty());
    }
    for scheme in ["codevisor", "codevisor-dev", "codevisor-dev-0123456789"] {
        let url = format!("{scheme}://SESSION/{target}");
        assert!(!events.allow(&url, Frame::popup(false, false, false)));
        assert!(
            matches!(receiver.try_recv(), Ok(Event::Emit(BrowserEvent::OpenSession(id))) if id == target)
        );
    }
    for url in [
        format!("codevisor-dev-unknown://session/{target}"),
        format!("codevisor://session/{target}?state=hidden"),
        format!("codevisor://session/{target}#fragment"),
        format!("codevisor://user@session/{target}"),
        format!("codevisor://session:80/{target}"),
        format!("codevisor://session/other/../{target}"),
        "codevisor://cloud-auth?ott=test".into(),
        "codevisor://plugin-oauth?code=test".into(),
    ] {
        assert!(!events.allow(&url, Frame::Main));
        assert!(receiver.is_empty());
    }
}

#[test]
fn popup_destinations_are_filtered_before_a_workspace_event_is_created() {
    let (sender, receiver) = async_channel::unbounded();
    let events = Events {
        sender,
        plugin: None,
        password: Some(Rc::from("synthetic-credential")),
        popup: None,
        preview: None,
    };
    for address in [
        "https://host/path/%73ynthetic-credential",
        "file:///tmp",
        "javascript:alert(1)",
        "http://host/?code=one",
        "https://host/v1/plugins/panes/token/",
        "codevisor://session/not-an-id",
    ] {
        assert!(!events.allow(address, Frame::popup(true, false, false)));
    }
    assert!(receiver.is_empty());
    events.state(Snapshot {
        url: "https://site.test/".into(),
        title: "test synthetic-credential".into(),
        ..Default::default()
    });
    assert!(matches!(receiver.try_recv(), Ok(Event::State(snapshot)) if snapshot.title.is_empty()));
    for (tab, shift, alt, expected) in [
        (true, false, false, BrowserLinkDestination::BackgroundTab),
        (true, true, false, BrowserLinkDestination::ForegroundTab),
        (false, false, false, BrowserLinkDestination::ForegroundTab),
        (false, true, false, BrowserLinkDestination::Window),
        (true, false, true, BrowserLinkDestination::SplitRight),
    ] {
        assert!(!events.allow(
            "http://proxy.localhost:8080/docs",
            Frame::popup(tab, shift, alt)
        ));
        let Ok(Event::Route(route)) = receiver.try_recv() else {
            panic!("missing route")
        };
        assert_eq!(
            route,
            BrowserRoute::OpenLink {
                url: "http://localhost:8080/docs".into(),
                destination: expected,
            }
        );
        assert_eq!(
            route.fallback(),
            Some(BrowserEvent::NewTab("http://localhost:8080/docs".into()))
        );
    }
    assert!(!events.allow(
        "codevisor://session/e90e88f6-a448-4b20-a9f3-205089c3eec5",
        Frame::Main
    ));
    assert!(
        matches!(receiver.try_recv(), Ok(Event::Emit(BrowserEvent::OpenSession(id))) if id == "e90e88f6-a448-4b20-a9f3-205089c3eec5")
    );
}

#[test]
fn previews_only_accept_in_memory_documents_and_cannot_issue_browser_actions() {
    for kind in [Preview::Html, Preview::Model] {
        check_preview(kind);
    }
}

fn check_preview(kind: Preview) {
    let (sender, receiver) = async_channel::unbounded();
    let events = Events::new(sender, &Config::Preview(kind));
    assert!(events.accepts_document(crate::model::PAGE));
    assert_eq!(
        events.accepts_document("<p>Open document</p>"),
        kind == Preview::Html
    );
    for source in [Preview::Html, Preview::Model] {
        events.send(Event::PreviewLoaded(source));
        assert_eq!(
            matches!(receiver.try_recv(), Ok(Event::PreviewLoaded(from)) if from == kind),
            kind == source
        );
    }
    assert!(receiver.is_empty());
    let popup = Frame::popup(false, false, false);
    for allowed in ["about:blank", "about:blank#part"] {
        assert!(events.allow(allowed, Frame::Main));
        assert!(events.allow(allowed, Frame::Response));
        assert!(!events.allow(allowed, Frame::Child));
        assert!(!events.allow(allowed, popup));
        assert!(!events.allow_popup(allowed));
    }
    for url in [
        "",
        "file:///tmp/test",
        "http://localhost:3000",
        "https://example.test/v1/sessions/other",
        "codevisor://open",
        "about:blank?go=away",
        "about:srcdoc",
        "data:text/html,example",
        "blob:https://example.test/token",
    ] {
        for frame in [Frame::Main, Frame::Child, Frame::Response, popup] {
            assert!(!events.allow(url, frame), "{url}");
        }
        assert!(!events.allow_popup(url));
        assert!(events.link(url).is_none());
    }
    events.closed_by_page();
    events.message("about:blank", "{}");
    events.evaluated(Query::Activity, 0, "[true]");
    events.send(Event::Route(BrowserRoute::SignInReturn));
    events.send(Event::CopyLink("https://example.test".into()));
    assert!(receiver.is_empty());
    events.send(Event::Ready);
    assert!(matches!(receiver.try_recv(), Ok(Event::Ready)));
    drop(receiver);
    assert!(!events.allow("about:blank", Frame::Main));
}

#[test]
fn only_interactive_views_forward_native_presses() {
    for preview in [None, Some(Preview::Html), Some(Preview::Model)] {
        let (sender, receiver) = async_channel::unbounded();
        let events = Events {
            sender,
            plugin: None,
            password: None,
            popup: None,
            preview,
        };
        events.page_pressed();
        assert_eq!(
            matches!(receiver.try_recv(), Ok(Event::PagePressed(_))),
            preview.is_none()
        );
    }
}

#[test]
fn preview_clicks_only_pass_a_link_id_and_never_permit_navigation() {
    let target = "about:blank?cv-link=00112233-4455-4677-8899-aabbccddeeff";
    for kind in [Preview::Html, Preview::Model] {
        let (tx, rx) = async_channel::unbounded();
        let events = Events::new(tx, &Config::Preview(kind));
        for frame in [
            Frame::Main,
            Frame::Child,
            Frame::Response,
            Frame::popup(false, false, false),
        ] {
            assert!(!events.allow(target, frame));
        }
        for invalid in [
            "about:blank#start",
            "about:blank?cv-link=123",
            "file:///private/secret",
            "https://example.org",
        ] {
            events.preview_link(invalid);
        }
        assert!(rx.is_empty());
        events.preview_link(target);
        assert_eq!(
            matches!(rx.try_recv(),Ok(Event::PreviewLink(link)) if Some(link)==crate::html::Link::parse(target)),
            kind == Preview::Html
        );
    }
}
