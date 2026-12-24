use super::*;
use crate::review::{failure, snapshot};
use reqwest::StatusCode;
use serde_json::{Value, json};

fn comparison(root: &str, revision: &str, files: Value) -> Arc<Snapshot> {
    Arc::new(
        serde_json::from_value(json!({
            "repositoryRoot": root, "revision": revision, "truncated": false, "files": files,
        }))
        .unwrap(),
    )
}

fn files(revision: &str, paths: &[&str]) -> Arc<Snapshot> {
    let files = paths
        .iter()
        .map(|path| {
            json!({
                "path": path, "status": "modified", "oldText": "before", "newText": revision,
            })
        })
        .collect();
    comparison("/repo", revision, Value::Array(files))
}

fn complete(changes: &mut Changes, request: Request, data: Arc<Snapshot>) {
    let ticket = request.ticket;
    let prepared = request.prepare(data).unwrap();
    assert!(changes.finish(ticket, Ok(prepared)));
}

fn refresh(changes: &mut Changes, data: Arc<Snapshot>) {
    let request = changes.begin(Load::Refresh).unwrap();
    assert_eq!(request.revision(), None);
    complete(changes, request, data);
}

fn select(changes: &mut Changes, target: Option<String>) {
    let request = changes.begin(Load::Select(target)).unwrap();
    let data = request.local.clone().unwrap();
    complete(changes, request, data);
}

#[test]
fn menu_choices_follow_paths_across_reordering_and_ignore_removed_files() {
    let mut changes = Changes::new(None);
    let initial = files("one", &["a", "b", "c"]);
    let b = snapshot::absolute(&initial, &initial.files[1]);
    let c = snapshot::absolute(&initial, &initial.files[2]);
    refresh(&mut changes, initial);
    let poll = changes.begin(Load::Poll).unwrap();
    complete(&mut changes, poll, files("two", &["b", "d"]));
    select(&mut changes, Some(b));
    let page = changes.page().unwrap();
    assert_eq!(page.open_path(), Some("/repo/b"));
    assert_eq!(page.prepared.files.len(), 1);
    assert!(page.prepared.find("b").is_some());
    assert!(changes.begin(Load::Select(Some(c))).is_none());
    assert_eq!(changes.page().unwrap().open_path(), Some("/repo/b"));
    select(&mut changes, None);
    let all = changes.page().unwrap();
    assert_eq!(all.open_path(), None);
    assert_eq!(all.prepared.files.len(), 2);
}

#[test]
fn a_late_poll_cannot_overwrite_a_newer_selection_or_its_revision() {
    let mut changes = Changes::new(None);
    refresh(&mut changes, files("one", &["a", "b"]));
    let older = changes.begin(Load::Poll).unwrap();
    let ticket = older.ticket;
    let result = older.prepare(files("late", &["c"]));
    select(&mut changes, Some("/repo/b".into()));
    assert!(!changes.finish(ticket, result));
    assert_eq!(changes.page().unwrap().open_path(), Some("/repo/b"));
    assert_eq!(changes.begin(Load::Poll).unwrap().revision(), Some("one"));
}

#[test]
fn a_missing_target_never_falls_back_to_an_unrelated_basename_or_all_files() {
    let mut changes = Changes::new(Some("/repo/nested/a".into()));
    refresh(&mut changes, files("one", &["a", "nested/b"]));
    let page = changes.page().unwrap();
    assert!(page.prepared.files.is_empty());
    assert!(page.selected().is_none());
    let poll = changes.begin(Load::Poll).unwrap();
    complete(&mut changes, poll, files("two", &["a", "nested/a"]));
    let page = changes.page().unwrap();
    assert_eq!(page.open_path(), Some("/repo/nested/a"));
    assert_eq!(page.prepared.files.len(), 1);
}

#[test]
fn opening_a_rename_uses_the_current_machine_path_and_survives_the_next_revision() {
    let mut changes = Changes::new(Some("c:/repo/SRC/old.rs".into()));
    let root = r"C:\Repo";
    refresh(
        &mut changes,
        comparison(
            root,
            "one",
            json!([
                {"path":"src/new.rs","oldPath":"src/old.rs","status":"renamed","omitted":"binary"}
            ]),
        ),
    );
    assert_eq!(
        changes.page().unwrap().open_path(),
        Some(r"C:\Repo\src\new.rs")
    );
    refresh(
        &mut changes,
        comparison(
            root,
            "two",
            json!([
                {"path":"src/new.rs","status":"deleted","oldText":"removed"}
            ]),
        ),
    );
    let page = changes.page().unwrap();
    assert_eq!(page.selected().unwrap().path, "src/new.rs");
    assert!(page.prepared.find("src/new.rs").is_some());
    assert!(page.open_path().is_none());
}

#[test]
fn first_load_failure_polls_without_a_revision_and_recovers_after_the_first_turn() {
    let mut changes = Changes::new(None);
    let first = changes.begin(Load::Refresh).unwrap();
    let ticket = first.ticket;
    let failure = failure::decode(
        StatusCode::NOT_FOUND,
        br#"{"code":"no_turn_snapshot","error":"No turn yet"}"#,
    );
    let result = failure.and_then(|data| first.prepare(Arc::new(data)));
    assert!(changes.finish(ticket, result));
    let Display::Failed(error) = &changes.display else {
        panic!("expected a review failure")
    };
    assert_eq!(error.kind, failure::Kind::NoTurnSnapshot);
    let poll = changes.begin(Load::Poll).unwrap();
    assert_eq!(poll.revision(), None);
    complete(&mut changes, poll, files("turn", &["new"]));
    assert!(changes.page().unwrap().prepared.find("new").is_some());
}

#[test]
fn a_failed_poll_preserves_the_display_and_retries_the_unprepared_revision() {
    let mut changes = Changes::new(None);
    refresh(&mut changes, files("good", &["a"]));
    let poll = changes.begin(Load::Poll).unwrap();
    let ticket = poll.ticket;
    let result = poll.prepare(files("bad", &["../outside"]));
    assert!(result.is_err());
    assert!(changes.finish(ticket, result));
    assert!(changes.page().unwrap().prepared.find("a").is_some());
    let retry = changes.begin(Load::Poll).unwrap();
    assert_eq!(retry.revision(), Some("good"));
    complete(&mut changes, retry, files("bad", &["b"]));
    assert!(changes.page().unwrap().prepared.find("b").is_some());
}

#[test]
fn a_previously_omitted_file_shows_available_text_even_when_its_blobs_are_unchanged() {
    let mut changes = Changes::new(None);
    let previous = comparison(
        "/repo",
        "one",
        json!([
            {"path":"a", "status":"modified", "fingerprint":"old..new", "omitted":"tooLarge"}
        ]),
    );
    refresh(&mut changes, previous);
    let file = changes.page().unwrap().prepared.find("a").unwrap();
    assert!(file.notice.is_some());
    let current = comparison(
        "/repo",
        "two",
        json!([
            {"path":"a", "status":"modified", "fingerprint":"old..new", "oldText":"before", "newText":"after"}
        ]),
    );
    let poll = changes.begin(Load::Poll).unwrap();
    complete(&mut changes, poll, current);
    let file = changes.page().unwrap().prepared.find("a").unwrap();
    assert!(file.notice.is_none());
    assert_eq!((file.diff.deletions(), file.diff.additions()), (1, 1));
}

#[test]
fn unchanged_preserves_files_and_only_applies_to_the_requested_comparison() {
    let mut changes = Changes::new(Some("/repo/a".into()));
    refresh(&mut changes, files("one", &["a"]));
    let unchanged = |root: &str, revision: &str, base: Option<&str>| {
        let mut data = files(revision, &[]);
        let header = Arc::get_mut(&mut data).unwrap();
        header.repository_root = root.to_owned();
        header.base = base.map(str::to_owned);
        header.unchanged = true;
        data
    };
    let mut poll = changes.begin(Load::Poll).unwrap();
    let matching = unchanged("/repo", "one", None);
    assert!(!poll.retry_full(&matching));
    complete(&mut changes, poll, matching);
    let page = changes.page().unwrap();
    assert_eq!(page.open_path(), Some("/repo/a"));
    assert!(page.prepared.find("a").is_some());
    for mismatch in [
        unchanged("/another", "one", None),
        unchanged("/repo", "two", None),
        unchanged("/repo", "one", Some("other")),
    ] {
        let mut poll = changes.begin(Load::Poll).unwrap();
        assert!(poll.retry_full(&mismatch));
        assert_eq!(poll.revision(), None);
        assert!(!poll.retry_full(&mismatch));
        assert!(poll.prepare(mismatch).is_err());
    }
    let manual = changes.begin(Load::Refresh).unwrap();
    assert_eq!(manual.revision(), None);
    assert!(manual.prepare(unchanged("/repo", "one", None)).is_err());
}

#[test]
fn invalid_paths_and_duplicate_files_cannot_become_review_targets() {
    let previous = Prepared::default();
    for (root, path) in [
        ("relative", "a"),
        ("/repo/../other", "a"),
        ("/repo", "/elsewhere"),
        ("/repo", "a/../b"),
        ("/repo", "~/outside"),
        ("/repo", "a\0b"),
        ("/repo", ".git/config"),
        ("/repo", r"C:\elsewhere"),
        (r"C:\repo", r"..\outside"),
        (r"C:\repo", r"\\host\share\a"),
        (r"C:\repo", "a:stream"),
    ] {
        let data = comparison(root, "one", json!([{"path":path, "status":"added"}]));
        assert!(
            Page::prepare(data, None, &previous).is_err(),
            "{root} {path}"
        );
    }
    let rename = comparison(
        "/repo",
        "one",
        json!([
            {"path":"valid", "oldPath":"../invalid", "status":"renamed"}
        ]),
    );
    assert!(Page::prepare(rename, None, &previous).is_err());
    assert!(Page::prepare(files("one", &["a", "a"]), None, &previous).is_err());
    let data = files("one", &[r"src/a\b"]);
    let page = Page::prepare(data, Some(r"/repo/src/a\b".into()), &previous).unwrap();
    assert_eq!(page.open_path(), Some(r"/repo/src/a\b"));
}

#[test]
fn recovery_depends_on_the_git_error_code_even_when_the_http_status_is_shared() {
    for (code, kind) in [
        ("not_git_repository", failure::Kind::NotGitRepository),
        ("unknown_base", failure::Kind::UnknownBase),
        ("future_error", failure::Kind::Other),
    ] {
        let body = json!({"code":code, "error":"comparison unavailable"}).to_string();
        let error = failure::decode(StatusCode::UNPROCESSABLE_ENTITY, body.as_bytes())
            .err()
            .unwrap();
        let failure = Failure::from(error);
        assert_eq!(failure.kind, kind);
        assert_eq!(failure.message, "comparison unavailable");
    }
}
