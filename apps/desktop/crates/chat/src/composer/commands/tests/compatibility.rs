use super::*;
use desktop_core::ServerError;
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    net::TcpListener,
};

async fn load(
    project: Option<&'static str>,
    session: Option<&'static str>,
    status: u16,
    body: &'static str,
) -> (anyhow::Result<ComposerSkills>, Vec<String>) {
    let server = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let client = Client::new(&format!("http://{}", server.local_addr().unwrap()), None).unwrap();
    let mut request =
        tokio::spawn(async move { ComposerSkills::load(&client, project, session).await });
    let mut paths = Vec::new();
    loop {
        let socket = tokio::select! {
            result = &mut request => return (result.unwrap(), paths),
            accepted = server.accept() => accepted.unwrap().0,
        };
        let mut stream = BufReader::new(socket);
        let mut headers = String::new();
        while !headers.ends_with("\r\n\r\n") {
            assert_ne!(stream.read_line(&mut headers).await.unwrap(), 0);
        }
        let path = headers
            .lines()
            .next()
            .unwrap()
            .strip_prefix("GET ")
            .unwrap()
            .strip_suffix(" HTTP/1.1")
            .unwrap();
        paths.push(path.to_owned());
        let (code, bytes) = match paths.len() {
            1 => (status, body),
            2 => (
                200,
                r#"{"skills":[
                {"directoryName":"field-notes","name":"Field Notes","description":"Write notes"},
                {"directoryName":"Review","name":"Shadow native"},
                {"directoryName":"verify","description":null,"invalid":null},
                {"directoryName":"execute"},
                {"directoryName":"codevisor-bots"},
                {"directoryName":"attaching-files"},
                {"directoryName":"broken","invalid":true},
                {"directoryName":"../not-a-skill"},
                {"directoryName":"bad\ncommand"}
            ]}"#,
            ),
            _ => panic!("unexpected repeated skill request"),
        };
        let response = format!(
            "HTTP/1.1 {code} Response\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{bytes}",
            bytes.len()
        );
        stream
            .get_mut()
            .write_all(response.as_bytes())
            .await
            .unwrap();
    }
}

#[tokio::test]
async fn missing_scoped_route_offers_valid_legacy_directory_names_with_native_precedence() {
    let (catalog, model) = fixture();
    let config = ComposerConfig::resolve(&catalog, &model, &mut BTreeMap::new()).unwrap();
    for (session, scoped) in [
        (None, "/v1/composer-skills?projectId=repo%2Fone"),
        (
            Some("chat & a"),
            "/v1/composer-skills?projectId=repo%2Fone&sessionId=chat%20%26%20a",
        ),
    ] {
        let (loaded, paths) = load(Some("repo/one"), session, 404, "{}").await;
        assert_eq!(paths, [scoped, "/v1/skills"]);
        let mut menu = Suggestions::default();
        menu.merge(&catalog, Some(&model.harness), &loaded.unwrap());
        assert_eq!(
            query(&mut menu, "$", &config),
            ["$field-notes", "$review", "$verify"]
        );
        assert_eq!(
            menu.row(0),
            Some(("$field-notes", "Write notes", "Codevisor"))
        );
        assert_eq!(menu.row(1), Some(("$review", "Inspect changes", "Project")));
        assert_eq!(menu.row(2), Some(("$verify", "", "Codevisor")));
        assert_eq!(query(&mut menu, "/field", &config), ["$field-notes"]);
    }
}

#[tokio::test]
async fn current_catalog_preserves_scoped_builtins_and_authoritative_empty_results() {
    let (empty, paths) = load(None, None, 200, r#"{"skills":[]}"#).await;
    assert!(empty.unwrap().skills.is_empty());
    assert_eq!(paths, ["/v1/composer-skills"]);
    let (skills, paths) = load(
        None,
        Some("one"),
        200,
        r#"{"skills":[{"name":"browser-use","builtin":true}]}"#,
    )
    .await;
    assert_eq!(paths, ["/v1/composer-skills?sessionId=one"]);
    assert_eq!(skills.unwrap().skills[0].name, "browser-use");
}

#[tokio::test]
async fn malformed_or_denied_responses_never_read_global_skills() {
    for status in [200, 401, 403, 500] {
        let (loaded, paths) = load(None, None, status, r#"{"message":"404"}"#).await;
        assert_eq!(paths, ["/v1/composer-skills"]);
        let err = loaded.err().unwrap();
        if status != 200 {
            assert_eq!(err.downcast_ref::<ServerError>().unwrap().status, status);
        } else {
            assert!(err.downcast_ref::<ServerError>().is_none());
        }
    }
}
