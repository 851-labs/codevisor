use super::*;
use std::fs;

fn visit(n: usize) -> Visit {
    Visit {
        url: format!("https://example.org/{n}"),
        title: format!("Page {n}"),
    }
}

fn path(profile: &BrowserProfile) -> PathBuf {
    profile
        .root
        .as_ref()
        .unwrap()
        .join("browser-history")
        .join(format!("{}.json", profile.key))
}

fn thumbnail(width: u32) -> std::sync::Arc<gpui::Image> {
    let mut png = std::io::Cursor::new(Vec::new());
    image::DynamicImage::new_rgba8(width, 16)
        .write_to(&mut png, image::ImageFormat::Png)
        .unwrap();
    std::sync::Arc::new(gpui::Image::from_bytes(
        gpui::ImageFormat::Png,
        png.into_inner(),
    ))
}

async fn icons(profile: &BrowserProfile) -> crate::favicon::Icons {
    let (ready, icons) = oneshot::channel();
    replay(
        profile,
        [disk::Command::LoadIcons(profile.key.clone(), ready)],
    )
    .await;
    icons.await.unwrap()
}

#[tokio::test]
async fn page_thumbnails_survive_restart_only_for_visited_origins_in_that_profile() {
    use disk::Command::*;
    let dir = tempfile::tempdir().unwrap();
    let profile = BrowserProfile::new(dir.path(), "first");
    let other = BrowserProfile::new(dir.path(), "second");
    let page = url::Url::parse(&visit(1).url).unwrap();
    let key = profile.key.clone();
    let missing = page.join("//other.test/").unwrap();
    replay(
        &profile,
        [
            Record(key.clone(), visit(1)),
            Icon(key.clone(), page.origin(), thumbnail(16)),
            Icon(key.clone(), missing.origin(), thumbnail(16)),
        ],
    )
    .await;
    replay(&other, [Record(other.key.clone(), visit(1))]).await;
    let saved = icons(&profile).await;
    assert!(saved.image(&page.join("/another").unwrap()).is_some());
    assert!(saved.image(&missing).is_none());
    assert!(icons(&other).await.image(&page).is_none());
    let files = || {
        fs::read_dir(path(&profile).parent().unwrap())
            .unwrap()
            .filter_map(Result::ok)
            .map(|e| e.path())
            .filter(|p| p.extension().is_some_and(|ext| ext == "png"))
            .collect::<Vec<_>>()
    };
    assert_eq!(files().len(), 1);
    let file = files().pop().unwrap();
    assert!(
        !file
            .file_name()
            .unwrap()
            .to_string_lossy()
            .contains("example")
    );
    for invalid in [
        thumbnail(65).bytes().to_vec(),
        vec![0; 24 * 1024 + 1],
        b"invalid".to_vec(),
    ] {
        fs::write(&file, invalid).unwrap();
        assert!(icons(&profile).await.image(&page).is_none());
    }
    let (reply, cleared) = oneshot::channel();
    replay(
        &profile,
        [
            Clear(key.clone(), reply),
            Icon(key, page.origin(), thumbnail(16)),
        ],
    )
    .await;
    cleared.await.unwrap().unwrap();
    assert!(files().is_empty());
}

#[tokio::test]
async fn evicting_the_last_visit_for_an_origin_removes_its_thumbnail() {
    use disk::Command::*;
    let dir = tempfile::tempdir().unwrap();
    let profile = BrowserProfile::new(dir.path(), "first");
    let page = url::Url::parse(&visit(1).url).unwrap();
    let key = profile.key.clone();
    replay(
        &profile,
        [
            Record(key.clone(), visit(1)),
            Record(key.clone(), visit(2)),
            Icon(key.clone(), page.origin(), thumbnail(16)),
        ],
    )
    .await;
    let new_visit = |n| {
        Record(
            key.clone(),
            Visit {
                url: format!("https://another.test/{n}"),
                title: "Other".into(),
            },
        )
    };
    replay(&profile, (0..MAX_HISTORY - 1).map(new_visit)).await;
    assert!(icons(&profile).await.image(&page).is_some());
    replay(&profile, [new_visit(MAX_HISTORY)]).await;
    assert_eq!(
        fs::read_dir(path(&profile).parent().unwrap())
            .unwrap()
            .count(),
        1
    );
}

async fn replay(
    profile: &BrowserProfile,
    commands: impl IntoIterator<Item = disk::Command>,
) -> Recent {
    let (tx, rx) = async_channel::unbounded();
    let (ready, loaded) = oneshot::channel();
    tx.try_send(disk::Command::Load(profile.key.clone(), ready))
        .unwrap();
    for command in commands {
        tx.try_send(command).unwrap();
    }
    drop(tx);
    disk::run(path(profile).parent().unwrap().to_owned(), rx).await;
    loaded.await.unwrap()
}

#[tokio::test]
async fn restart_is_scoped_and_revisits_replace_titles_in_recency_order() {
    let root = tempfile::tempdir().unwrap();
    let profile = BrowserProfile::new(root.path(), "../one");
    let other = BrowserProfile::new(root.path(), "two");
    let elsewhere = BrowserProfile::new(root.path().join("other"), "../one");
    let pages = (0..205).map(|n| disk::Command::Record(profile.key.clone(), visit(n)));
    replay(&profile, pages).await;
    assert!(replay(&other, []).await.visits().next().is_none());
    assert!(replay(&elsewhere, []).await.visits().next().is_none());
    assert_ne!(elsewhere.key, profile.key);
    let renamed = Visit {
        title: "New title".into(),
        ..visit(10)
    };
    replay(
        &profile,
        [disk::Command::Record(profile.key.clone(), renamed.clone())],
    )
    .await;
    let restored = replay(&profile, []).await;
    assert_eq!(restored.visits().count(), 200);
    assert_eq!(restored.visits().next(), Some(&renamed));
    assert_eq!(restored.visits().nth(1), Some(&visit(204)));
    assert_eq!(restored.visits().last(), Some(&visit(5)));
    assert_eq!(
        restored.visits().filter(|v| v.url == renamed.url).count(),
        1
    );
    assert_eq!(
        fs::read_dir(root.path().join("browser-history"))
            .unwrap()
            .count(),
        1
    );
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let file = path(&profile);
        assert_eq!(file.metadata().unwrap().permissions().mode() & 0o077, 0);
    }
}

#[tokio::test]
async fn clear_is_ordered_after_queued_saves_and_before_new_visits() {
    use disk::Command::*;
    let root = tempfile::tempdir().unwrap();
    let profile = BrowserProfile::new(root.path(), "one");
    let other = BrowserProfile::new(root.path(), "two");
    replay(&other, [Record(other.key.clone(), visit(4))]).await;
    replay(&profile, [Record(profile.key.clone(), visit(1))]).await;
    let (tx, done) = oneshot::channel();
    replay(
        &profile,
        [
            Record(profile.key.clone(), visit(2)),
            Clear(profile.key.clone(), tx),
        ],
    )
    .await;
    done.await.unwrap().unwrap();
    assert!(!path(&profile).exists());
    assert_eq!(replay(&other, []).await.visits().next(), Some(&visit(4)));
    let (tx, done) = oneshot::channel();
    replay(
        &profile,
        [
            Clear(profile.key.clone(), tx),
            Record(profile.key.clone(), visit(3)),
        ],
    )
    .await;
    done.await.unwrap().unwrap();
    assert_eq!(replay(&profile, []).await.0, [visit(3)]);
}

#[tokio::test]
async fn corrupt_or_private_saved_data_cannot_become_completions() {
    let dir = tempfile::tempdir().unwrap();
    let profile = BrowserProfile::new(dir.path(), "test");
    let path = path(&profile);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(&path, b"not valid JSON").unwrap();
    assert!(replay(&profile, []).await.0.is_empty());
    fs::write(
        &path,
        r#"[
        {"url":"https://site.test/?code=secret","title":"Login"},
        {"url":"file:///tmp/test","title":"file"},
        {"url":"not-an-address","title":"bad"},
        {"url":"https://site.test/v1/plugins/panes/secret/","title":"bad"},
        {"url":"http://proxy.localhost:8080/","title":"http://proxy.localhost:8080/"}
    ]"#,
    )
    .unwrap();
    let restored = replay(
        &profile,
        [disk::Command::Record(profile.key.clone(), visit(1))],
    )
    .await;
    assert_eq!(
        restored.0,
        [Visit {
            url: "http://localhost:8080/".into(),
            title: "localhost".into()
        }]
    );
    let data = fs::read_to_string(path).unwrap();
    assert!(!data.contains("secret") && !data.contains("proxy.localhost"));
}

#[test]
fn navigation_during_initial_read_wins_over_older_titles() {
    let mut recent = Recent::default();
    let mut saved = Recent::default();
    saved.record(visit(1));
    saved.record(visit(2));
    let updated = Visit {
        title: "Changed".into(),
        ..visit(2)
    };
    recent.record(updated.clone());
    recent.record(visit(3));
    recent.merge(saved);
    assert_eq!(recent.0, [visit(3), updated, visit(1)]);
}

#[tokio::test]
async fn profile_reset_includes_unopened_machines_without_removing_unrelated_data() {
    use disk::Command::*;
    let dir = tempfile::tempdir().unwrap();
    let profile = BrowserProfile::new(dir.path(), "active");
    let closed = BrowserProfile::new(dir.path(), "closed");
    replay(&closed, [Record(closed.key.clone(), visit(2))]).await;
    let unrelated = dir.path().join("browser-history/other.json");
    fs::write(&unrelated, b"other").unwrap();
    let orphan = path(&closed).with_extension("partial.pending");
    fs::write(&orphan, b"interrupted write").unwrap();
    let icon = path(&closed).with_extension(format!("{}.png", "7".repeat(64)));
    fs::write(&icon, b"stale icon").unwrap();
    let unrelated_image = path(&closed).with_extension("unrelated.png");
    fs::write(&unrelated_image, b"other image").unwrap();
    let (tx, done) = oneshot::channel();
    replay(
        &profile,
        [
            Record(profile.key.clone(), visit(1)),
            Reset(tx),
            Record(profile.key.clone(), visit(3)),
        ],
    )
    .await;
    done.await.unwrap().unwrap();
    assert_eq!(replay(&profile, []).await.0, [visit(3)]);
    assert!(replay(&closed, []).await.0.is_empty());
    assert_eq!(fs::read(unrelated).unwrap(), b"other");
    assert!(!orphan.exists());
    assert!(!icon.exists());
    assert_eq!(fs::read(unrelated_image).unwrap(), b"other image");
}

#[cfg(unix)]
#[tokio::test]
async fn a_redirected_history_folder_cannot_read_or_remove_another_profiles_file() {
    let dir = tempfile::tempdir().unwrap();
    let elsewhere = tempfile::tempdir().unwrap();
    let profile = BrowserProfile::new(dir.path(), "active");
    std::os::unix::fs::symlink(elsewhere.path(), dir.path().join("browser-history")).unwrap();
    let file = path(&profile);
    fs::write(&file, serde_json::to_vec(&[visit(1)]).unwrap()).unwrap();
    let (tx, done) = oneshot::channel();
    let before = replay(&profile, [disk::Command::Clear(profile.key.clone(), tx)]).await;
    assert!(before.0.is_empty());
    assert!(done.await.unwrap().is_err());
    assert!(file.exists());
}
