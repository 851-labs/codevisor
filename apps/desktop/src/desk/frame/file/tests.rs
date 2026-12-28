use super::*;
use crate::desk::frame::{split::layout_target, tests::ordinary};
use std::{fs, os::unix::fs::symlink, path::PathBuf};
use tempfile::TempDir;

const IMAGE: Uuid = Uuid::from_u128(0xab);

fn image_tab(dir: &TempDir) -> (Navigation, PathBuf) {
    let root = dir.path().canonicalize().unwrap().join("checkout");
    fs::create_dir(&root).unwrap();
    let path = root.join("image #1.PNG");
    image::RgbaImage::new(2, 1).save(&path).unwrap();
    let mut nav = ordinary();
    nav.checkouts.push(Checkout {
        id: "local".into(),
        server_id: Some("dev".into()),
        project_id: Some("p".into()),
        path: root.display().to_string(),
        ..Default::default()
    });
    let pane = &mut nav.panes[0];
    pane.id = IMAGE.to_string().to_ascii_uppercase();
    pane.pane_type = "file".into();
    pane.resource_kind = Some("file".into());
    pane.resource_id = Some(path.display().to_string());
    pane.checkout_id = Some("local".into());
    (nav, path)
}

fn selected(nav: &Navigation) -> Result<Destination> {
    file_destination(nav, "dev", IMAGE)
}

#[test]
fn a_registered_image_stays_bound_to_its_first_pane_path_and_file_version() {
    let dir = tempfile::tempdir().unwrap();
    let (nav, path) = image_tab(&dir);
    let capture = RegisteredFile::default();
    let variant = capture.clone();
    let before = capture.select(&nav, "dev", IMAGE).unwrap();
    assert_eq!(variant.select(&nav, "dev", IMAGE).unwrap(), before);

    let other = path.with_file_name("second.png");
    fs::copy(&path, &other).unwrap();
    let mut moved = nav.clone();
    moved.panes[0].resource_id = Some(other.display().to_string());
    assert!(variant.select(&moved, "dev", IMAGE).is_err());
    moved.panes[0] = nav.panes[0].clone();
    moved.workspaces[0].created_at = "later".into();
    assert!(variant.select(&moved, "dev", IMAGE).is_err());
    assert!(capture.select(&nav, "dev", IMAGE).is_ok());
    fs::rename(other, &path).unwrap();
    assert!(variant.select(&nav, "dev", IMAGE).is_err());
    assert!(capture.select(&nav, "dev", IMAGE).is_err());
}

#[test]
fn a_text_frame_cannot_change_to_an_image_between_variants() {
    let dir = tempfile::tempdir().unwrap();
    let (nav, path) = image_tab(&dir);
    let mut text = nav.clone();
    let source = path.with_extension("md");
    fs::write(&source, "notes").unwrap();
    text.panes[0].resource_id = Some(source.display().to_string());
    let capture = RegisteredFile::default();
    assert!(capture.select(&text, "dev", IMAGE).is_ok());
    assert!(capture.select(&nav, "dev", IMAGE).is_err());
    let other = RegisteredFile::default();
    assert!(other.select(&nav, "dev", IMAGE).is_ok());
    assert!(other.select(&text, "dev", IMAGE).is_err());
}

#[test]
fn an_image_is_a_standalone_target_but_cannot_supply_a_source_layout() {
    let dir = tempfile::tempdir().unwrap();
    let (mut nav, path) = image_tab(&dir);
    let layout = |nav: &Navigation| layout_target(nav, "dev", None, Some(IMAGE));
    assert_eq!(selected(&nav).unwrap().pane, nav.panes[0].id);
    assert!(layout(&nav).is_err());

    let text = path.with_extension("rs");
    fs::write(&text, "fn main() {}").unwrap();
    nav.panes[0].resource_id = Some(text.display().to_string());
    assert_eq!(layout(&nav).unwrap().pane, nav.panes[0].id);
    fs::File::create(text)
        .unwrap()
        .set_len(128 * 1024 + 1)
        .unwrap();
    assert!(selected(&nav).is_err());
}

#[test]
fn the_main_chat_cannot_lend_its_checkout_to_an_image_tab() {
    let dir = tempfile::tempdir().unwrap();
    let (mut nav, path) = image_tab(&dir);
    nav.workspaces[0].main_session_id = Some(nav.sessions[0].id.clone());
    nav.sessions[0].cwd = Some(nav.checkouts[0].path.clone());
    nav.sessions[0].checkout_id = Some("local".into());
    let mut other = nav.checkouts[0].clone();
    other.id = "other".into();
    other.path = path
        .parent()
        .unwrap()
        .with_file_name("elsewhere")
        .display()
        .to_string();
    fs::create_dir(&other.path).unwrap();
    nav.checkouts.push(other);
    nav.panes[0].checkout_id = Some("other".into());
    assert!(selected(&nav).is_err());

    let text = path.with_extension("md");
    fs::write(&text, "Notes").unwrap();
    nav.panes[0].resource_id = Some(text.display().to_string());
    assert!(selected(&nav).is_ok());
}

#[test]
fn image_frames_reject_ambiguous_or_ineligible_local_tabs() {
    let dir = tempfile::tempdir().unwrap();
    let (original, _) = image_tab(&dir);
    assert!(selected(&original).is_ok());
    for change in [
        |nav: &mut Navigation| nav.panes.push(nav.panes[0].clone()),
        |nav: &mut Navigation| nav.panes[0].id = IMAGE.simple().to_string(),
        |nav: &mut Navigation| nav.panes[0].resource_server_id = Some("peer".into()),
        |nav: &mut Navigation| nav.panes[0].pane_type = "review".into(),
        |nav: &mut Navigation| nav.panes[0].provider_id = "plugin".into(),
        |nav: &mut Navigation| nav.checkouts[0].retired_at = Some("1".into()),
        |nav: &mut Navigation| nav.checkouts.push(nav.checkouts[0].clone()),
        |nav: &mut Navigation| nav.projects[0].is_bot = true,
        |nav: &mut Navigation| nav.workspaces[0].is_archived = true,
    ] {
        let mut nav = original.clone();
        change(&mut nav);
        assert!(selected(&nav).is_err(), "{nav:?}");
    }
}

#[test]
fn image_paths_require_one_regular_link_and_exact_canonical_spelling() {
    let dir = tempfile::tempdir().unwrap();
    let (mut nav, path) = image_tab(&dir);
    let root = path.parent().unwrap();
    let link = root.join("also.png");
    fs::hard_link(&path, &link).unwrap();
    assert!(selected(&nav).is_err());
    fs::remove_file(&link).unwrap();
    assert!(selected(&nav).is_ok());

    symlink(&path, &link).unwrap();
    let folder = root.join("directory.png");
    fs::create_dir(&folder).unwrap();
    let alias = root.with_file_name("alias");
    symlink(root, &alias).unwrap();
    for invalid in [
        link,
        folder,
        root.join(".").join("image #1.PNG"),
        root.join("../checkout/image #1.PNG"),
    ] {
        nav.panes[0].resource_id = Some(invalid.display().to_string());
        assert!(selected(&nav).is_err(), "{invalid:?}");
    }
    nav.checkouts[0].path = alias.display().to_string();
    nav.panes[0].resource_id = Some(alias.join("image #1.PNG").display().to_string());
    assert!(selected(&nav).is_err());
}

#[test]
fn image_admission_obeys_the_stock_viewer_byte_limit_before_mounting() {
    let dir = tempfile::tempdir().unwrap();
    let (nav, path) = image_tab(&dir);
    let file = fs::OpenOptions::new().write(true).open(path).unwrap();
    let limit = 24 * 1024 * 1024;
    file.set_len(limit).unwrap();
    assert!(selected(&nav).is_ok());
    for size in [limit + 1, 32 * 1024 * 1024 + 1, 0] {
        file.set_len(size).unwrap();
        assert!(selected(&nav).is_err());
    }
}

#[test]
fn unsupported_media_never_enters_the_text_or_image_viewer() {
    let dir = tempfile::tempdir().unwrap();
    let (mut nav, path) = image_tab(&dir);
    for extension in ["apng", "gif", "heic", "svg", "pdf", "mov", "mp3", "obj"] {
        let other = path.with_extension(extension);
        fs::copy(&path, &other).unwrap();
        nav.panes[0].resource_id = Some(other.display().to_string());
        assert!(selected(&nav).is_err(), "{extension}");
    }
}
