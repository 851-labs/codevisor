use super::*;
use futures_util::FutureExt as _;
use serde_json::{Value, json};

fn status() -> Value {
    json!({
        "host":"github.com", "provider":"github", "cli":"gh",
        "supported":true, "cliInstalled":true, "signedIn":false, "copiesToSandboxes":true
    })
}

#[test]
fn the_send_only_stops_for_an_explicitly_copied_signed_out_host() {
    let github = GitHost::recognized("github.com".into()).unwrap();
    let review = |value| github.review(Some(serde_json::from_value(value).unwrap()));
    assert_eq!(github.review(None).unwrap(), None);
    let mut omitted = status();
    omitted.as_object_mut().unwrap().remove("copiesToSandboxes");
    assert_eq!(review(omitted).unwrap(), None);
    for (field, value, expected) in [
        ("copiesToSandboxes", false, None),
        ("signedIn", true, None),
        ("cliInstalled", true, Some(Review::SignIn)),
        ("cliInstalled", false, Some(Review::Install)),
        ("supported", false, Some(Review::Manual)),
    ] {
        let mut response = status();
        response[field] = json!(value);
        assert_eq!(review(response).unwrap(), expected);
    }
    for (field, value) in [
        ("host", "github.com.example"),
        ("provider", "gitlab"),
        ("cli", "glab"),
    ] {
        let mut response = status();
        response[field] = json!(value);
        assert!(review(response).is_err());
    }
}

#[test]
fn retry_and_completion_cannot_authorize_an_install_or_release_a_signed_out_send() {
    let git = GitHost::recognized("github.com".into()).unwrap();
    let recheck = |response, consent| {
        git.approval(Some(serde_json::from_value(response).unwrap()), consent)
            .unwrap()
    };
    assert_eq!(recheck(status(), None), Approval::Review(Review::SignIn));
    assert_eq!(recheck(status(), Some(Review::SignIn)), Approval::SignIn);
    let mut missing = status();
    missing["cliInstalled"] = json!(false);
    assert_eq!(
        recheck(missing.clone(), Some(Review::SignIn)),
        Approval::Review(Review::Install)
    );
    assert_eq!(recheck(missing, Some(Review::Install)), Approval::SignIn);
    let mut manual = status();
    manual["supported"] = json!(false);
    assert_eq!(
        recheck(manual, Some(Review::Manual)),
        Approval::Review(Review::Manual)
    );
    let mut signed_in = status();
    signed_in["signedIn"] = json!(true);
    assert_eq!(recheck(signed_in.clone(), None), Approval::Ready);
    assert_eq!(recheck(signed_in, Some(Review::SignIn)), Approval::Ready);
    assert!(git.approval(None, None).is_err());
    assert!(git.approval(None, Some(Review::SignIn)).is_err());
}

#[test]
fn only_the_reviewed_providers_device_page_can_receive_a_code() {
    for name in [
        "git.example",
        "github.com.example",
        "gitlab.",
        "gitlab.a@example.com",
    ] {
        assert!(GitHost::recognized(name.into()).is_none());
    }
    let github = GitHost::recognized("github.com".into()).unwrap();
    let waiting = json!({
        "id":"flow-1", "host":"github.com", "provider":"github", "state":"waiting",
        "userCode":"AB12-CD34", "verificationUrl":"https://github.com/login/device"
    });
    let validate = |value| github.validate(&serde_json::from_value(value).unwrap());
    validate(waiting.clone()).unwrap();
    for (field, value) in [
        ("provider", "gitlab"),
        ("id", "../flow"),
        ("userCode", "ABCD-EFGH\nother"),
        ("verificationUrl", "http://github.com/login/device"),
        ("verificationUrl", "https://github.com:8443/login/device"),
        ("verificationUrl", "https://github.com.example/login/device"),
        (
            "verificationUrl",
            "https://user:secret@github.com/login/device",
        ),
        (
            "verificationUrl",
            "https://github.com/login/device?next=private",
        ),
        (
            "verificationUrl",
            "https://github.com/login/oauth/authorize",
        ),
    ] {
        let mut flow = waiting.clone();
        flow[field] = json!(value);
        let error = validate(flow).unwrap_err();
        assert!(!format!("{error:#}").contains("secret"));
    }
    let gitlab = GitHost::recognized("gitlab.company.test".into()).unwrap();
    gitlab
        .validate(
            &serde_json::from_value(json!({
                "id":"glab", "host":"gitlab.company.test", "provider":"gitlab", "state":"waiting",
                "userCode":"ABCD-EFGH", "verificationUrl":"https://gitlab.company.test/oauth/device"
            }))
            .unwrap(),
        )
        .unwrap();
}

#[test]
fn a_cancelled_or_released_pane_cannot_begin_poll_or_delete_a_login() {
    let connection = |name: &str| {
        let machine = serde_json::from_value(json!({
            "id":name, "machineId":format!("instance-{name}"), "name":name,
            "platform":"linux", "version":"1"
        }))
        .unwrap();
        let client = Client::new(&format!("https://{name}.invalid"), None).unwrap();
        (machine, client)
    };
    let (routes, host) = Routes::pinned_pair(connection("composer"), connection("host")).unwrap();
    let plan = Plan {
        composer: routes.current.clone(),
        checkout: serde_json::from_value(json!({
            "id":"app", "name":"App", "createdAt":"2026-01-01", "repoUrl":"git@github.com:team/app",
            "locations":[{"id":"local","projectId":"app","serverId":"composer","folderPath":"/src/app","isGitRepository":true}]
        }))
        .unwrap(),
        host,
        git: GitHost::recognized("github.com".into()).unwrap(),
    };
    let (updates, _receiver) = mpsc::channel(1);
    let (stop, cancel) = oneshot::channel();
    stop.send(()).unwrap();
    assert_eq!(
        plan.authorize(Some(Review::Install), updates.clone(), cancel)
            .now_or_never()
            .unwrap()
            .unwrap(),
        Next::Finish(SandboxSignInEvent::Cancel)
    );

    drop(routes);
    let (_stop, mut cancel) = oneshot::channel();
    assert!(
        job::sign_in(&plan, "github.com", &updates, &mut cancel)
            .now_or_never()
            .unwrap()
            .is_err()
    );
    assert!(plan.for_poll().now_or_never().unwrap().is_err());
    assert!(plan.for_cancel().now_or_never().unwrap().is_err());
}
