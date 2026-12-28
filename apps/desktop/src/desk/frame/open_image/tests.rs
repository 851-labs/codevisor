use super::*;
use crate::{desk::frame::tests::ordinary, layout::Direction};
use std::{fs, os::unix::fs::symlink, path::PathBuf};
use tempfile::TempDir;

const ANCHOR: Uuid = Uuid::from_u128(0xab);
const NAME: &str = "Paper #2.png";

struct Fixture {
    _dir: TempDir,
    root: PathBuf,
    anchor: PathBuf,
    image: PathBuf,
    nav: Navigation,
}

impl Fixture {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap().join("project");
        let folder = root.join("assets");
        fs::create_dir_all(&folder).unwrap();
        let anchor = folder.join("note.md");
        let image = folder.join(NAME);
        fs::write(&anchor, "# Notes").unwrap();
        image::RgbaImage::new(1, 1).save(&image).unwrap();

        let mut nav = ordinary();
        nav.checkouts.push(Checkout {
            id: "main".into(),
            project_id: Some("p".into()),
            server_id: Some("dev".into()),
            path: root.display().to_string(),
            ..Default::default()
        });
        nav.workspaces[0].default_checkout_id = Some("main".into());
        nav.workspaces[0].root_directory = Some(nav.checkouts[0].path.clone());
        nav.panes.push(Pane {
            id: ANCHOR.to_string().to_ascii_uppercase(),
            pane_type: "file".into(),
            title: "Notes".into(),
            resource_kind: Some("file".into()),
            resource_id: Some(anchor.display().to_string()),
            checkout_id: Some("main".into()),
            ..nav.panes[0].clone()
        });
        Self {
            _dir: dir,
            root,
            anchor,
            image,
            nav,
        }
    }

    fn open(&mut self, image: &OpenImage) -> Result<ServerState> {
        let tab = prepare(image, &self.nav, "dev", ANCHOR)?;
        let mut state = ServerState::default();
        let layout = state.layouts.entry("w".into()).or_default();
        layout.reconcile(self.nav.panes_for("w").map(|p| p.id.as_str()));
        tab.install(&mut self.nav, &mut state, "dev")?;
        Ok(state)
    }
}

fn request() -> OpenImage {
    OpenImage::new(NAME.into()).unwrap()
}

#[test]
fn selecting_a_sibling_preserves_registered_tabs_and_shares_one_temporary_file_across_displays() {
    let mut fixture = Fixture::new();
    fs::copy(&fixture.image, fixture.root.join(NAME)).unwrap();
    let before = fixture.nav.clone();
    let image = request();
    let state = fixture.open(&image).unwrap();
    let nav = &fixture.nav;
    let variant = image.clone();
    let tab = variant.selected().unwrap();
    let target = tab.verify(nav, &state, "dev").unwrap();
    assert_eq!(nav.event_cursor, before.event_cursor);
    assert_eq!(nav.panes.len(), before.panes.len() + 1);
    assert_eq!(&nav.panes[..before.panes.len()], before.panes.as_slice());
    assert_eq!(nav.sessions.len(), before.sessions.len());
    assert!(state.local_tabs.is_empty());
    let preview = state
        .preview("w")
        .expect("the sibling is a temporary preview");
    assert_eq!(preview.pane, target.pane);
    assert_eq!(preview.path, fixture.image.display().to_string());
    assert_eq!(state.selected.as_deref(), Some("w"));
    assert_eq!(state.layouts["w"].focus, target.pane);
    assert_eq!(state.layouts["w"].tabs.len(), 3);
    let pane = nav.pane(&target.pane).unwrap();
    assert_eq!(pane, &image.selected().unwrap().pane);
    assert_eq!(pane.workspace_id, "w");
    assert_eq!(pane.checkout_id.as_deref(), Some("main"));
    assert_eq!(pane.provider_id, "codevisor");
    assert_eq!(pane.pane_type, "file");
    assert_eq!(pane.resource_kind.as_deref(), Some("file"));
    assert_eq!(pane.resource_id.as_deref(), fixture.image.to_str());
    assert_eq!(pane.title, NAME);
    assert!(pane.metadata.is_none() && pane.resource_server_id.is_none());
    assert_eq!(
        nav.directory(&nav.workspaces[0], Some(pane)),
        fixture.root.to_str()
    );
}

#[test]
fn an_existing_absolute_or_relative_image_pane_requires_normal_file_selection() {
    let fixture = Fixture::new();
    for path in [
        fixture.image.display().to_string(),
        format!("assets/{NAME}"),
        format!("./assets//{NAME}"),
        format!("assets/../assets/{NAME}"),
        format!("assets/{}", NAME.to_ascii_uppercase()),
    ] {
        let mut nav = fixture.nav.clone();
        nav.panes.push(Pane {
            id: Uuid::from_u128(0xcd).to_string(),
            resource_id: Some(path),
            ..nav.panes[1].clone()
        });
        let image = request();
        let error = prepare(&image, &nav, "dev", ANCHOR).err().unwrap();
        assert!(error.to_string().contains("--tab file:"));
        assert!(image.selected().is_err());
    }

    let mut other = fixture.nav.clone();
    other.panes.push(Pane {
        id: Uuid::from_u128(0xef).to_string(),
        resource_id: Some(fixture.root.join(NAME).display().to_string()),
        ..other.panes[1].clone()
    });
    assert!(prepare(&request(), &other, "dev", ANCHOR).is_ok());
}

#[test]
fn images_cannot_inherit_a_checkout_from_an_unverified_or_ambiguous_anchor() {
    let fixture = Fixture::new();
    let resolves = |nav: &Navigation| prepare(&request(), nav, "dev", ANCHOR).is_ok();
    assert!(resolves(&fixture.nav));
    for change in [
        |nav: &mut Navigation| nav.panes[1].id = ANCHOR.simple().to_string(),
        |nav: &mut Navigation| nav.panes.push(nav.panes[1].clone()),
        |nav: &mut Navigation| nav.panes[1].resource_server_id = Some("peer".into()),
        |nav: &mut Navigation| nav.panes[1].provider_id = "external".into(),
        |nav: &mut Navigation| nav.panes[1].pane_type = "markdown".into(),
        |nav: &mut Navigation| nav.panes[1].checkout_id = None,
        |nav: &mut Navigation| nav.panes[1].checkout_id = Some("unknown".into()),
        |nav: &mut Navigation| nav.workspaces[0].is_archived = true,
        |nav: &mut Navigation| nav.workspaces[0].server_id = "peer".into(),
        |nav: &mut Navigation| nav.projects[0].is_bot = true,
        |nav: &mut Navigation| nav.checkouts[0].retired_at = Some("1".into()),
        |nav: &mut Navigation| nav.checkouts[0].server_id = Some("peer".into()),
        |nav: &mut Navigation| nav.checkouts[0].project_id = Some("other".into()),
        |nav: &mut Navigation| nav.checkouts.push(nav.checkouts[0].clone()),
        |nav: &mut Navigation| {
            let mut duplicate = nav.checkouts[0].clone();
            duplicate.id = "different".into();
            nav.checkouts.push(duplicate);
        },
    ] {
        let mut nav = fixture.nav.clone();
        change(&mut nav);
        assert!(!resolves(&nav), "{nav:?}");
    }
}

#[test]
fn inherited_workspace_defaults_can_resolve_the_verified_main_worktree() {
    inherited_main_worktree(false);
    inherited_main_worktree(true);
}

fn inherited_main_worktree(nested: bool) {
    let fixture = Fixture::new();
    let mut nav = fixture.nav.clone();
    let project = if nested {
        fixture.root.parent().unwrap().to_owned()
    } else {
        let project = fixture.root.with_file_name("parent");
        fs::create_dir(&project).unwrap();
        project
    };
    nav.checkouts.push(Checkout {
        id: "project".into(),
        path: project.display().to_string(),
        ..nav.checkouts[0].clone()
    });
    nav.workspaces[0].main_session_id = Some(nav.sessions[0].id.clone());
    nav.sessions[0].checkout_id = Some("main".into());
    nav.sessions[0].cwd = Some(nav.checkouts[0].path.clone());
    nav.workspaces[0].default_checkout_id = Some("project".into());
    nav.workspaces[0].root_directory = Some(nav.checkouts[1].path.clone());
    nav.panes[1].checkout_id = Some("project".into());
    let selection = request();
    let tab = prepare(&selection, &nav, "dev", ANCHOR).unwrap();
    assert_eq!(tab.root, nav.checkouts[0].path);
    assert_eq!(tab.pane.checkout_id.as_deref(), Some("main"));

    nav.sessions[0].cwd = Some(nav.checkouts[1].path.clone());
    assert!(prepare(&request(), &nav, "dev", ANCHOR).is_err());
    nav.sessions[0].cwd = Some(nav.checkouts[0].path.clone());
    nav.workspaces[0].root_directory = Some(nav.checkouts[0].path.clone());
    assert!(prepare(&request(), &nav, "dev", ANCHOR).is_err());
}

#[test]
fn the_main_chat_cannot_authorize_files_outside_the_anchor_checkout() {
    let fixture = Fixture::new();
    let mut nav = fixture.nav.clone();
    let other = fixture.root.with_file_name("other");
    fs::create_dir(&other).unwrap();
    nav.checkouts.push(Checkout {
        id: "other".into(),
        path: other.display().to_string(),
        ..nav.checkouts[0].clone()
    });
    nav.workspaces[0].main_session_id = Some(nav.sessions[0].id.clone());
    nav.sessions[0].checkout_id = Some("main".into());
    nav.sessions[0].cwd = Some(nav.checkouts[0].path.clone());
    nav.panes[1].checkout_id = Some("other".into());
    assert!(prepare(&request(), &nav, "dev", ANCHOR).is_err());
}

#[test]
fn the_exact_sibling_must_be_a_nonempty_regular_file_with_one_link_within_the_viewer_limit() {
    let fixture = Fixture::new();
    let rejected = || assert!(prepare(&request(), &fixture.nav, "dev", ANCHOR).is_err());
    let elsewhere = fixture.root.join(NAME);
    fs::rename(&fixture.image, &elsewhere).unwrap();
    rejected();
    fs::create_dir(&fixture.image).unwrap();
    rejected();
    fs::remove_dir(&fixture.image).unwrap();
    symlink(&elsewhere, &fixture.image).unwrap();
    rejected();
    fs::remove_file(&fixture.image).unwrap();
    fs::hard_link(&elsewhere, &fixture.image).unwrap();
    rejected();
    fs::remove_file(&fixture.image).unwrap();
    let file = fs::File::create(&fixture.image).unwrap();
    rejected();
    file.set_len(32 * 1024 * 1024 + 1).unwrap();
    rejected();
    fs::copy(elsewhere, &fixture.image).unwrap();
    assert!(prepare(&request(), &fixture.nav, "dev", ANCHOR).is_ok());
}

#[test]
fn neither_a_redirected_directory_nor_an_alias_for_the_anchor_can_supply_an_image() {
    let fixture = Fixture::new();
    let mut nav = fixture.nav.clone();
    let alias = fixture.root.join("alias");
    symlink(fixture.anchor.parent().unwrap(), &alias).unwrap();
    for path in [
        alias.join("note.md"),
        fixture.root.join("assets/../assets/note.md"),
        fixture.root.join("./assets/note.md"),
    ] {
        nav.panes[1].resource_id = Some(path.display().to_string());
        assert!(prepare(&request(), &nav, "dev", ANCHOR).is_err());
    }
}

#[test]
fn a_replaced_file_or_checkout_invalidates_the_captured_image_before_publication() {
    for target in ["image", "anchor", "checkout"] {
        let mut fixture = Fixture::new();
        let image = request();
        let state = fixture.open(&image).unwrap();
        let tab = image.selected().unwrap();
        let file = match target {
            "image" => &fixture.image,
            "anchor" => &fixture.anchor,
            _ => &fixture.root,
        };
        let old = file.with_file_name("old");
        fs::rename(file, &old).unwrap();
        if target == "checkout" {
            fs::create_dir(file).unwrap();
            fs::rename(old.join("assets"), file.join("assets")).unwrap();
        } else {
            fs::copy(&old, file).unwrap();
        }
        assert!(tab.verify_files().is_err(), "{target}");
        assert!(tab.verify(&fixture.nav, &state, "dev").is_err(), "{target}");
    }
}

#[test]
fn retargeting_the_pane_or_changing_the_selection_or_layout_invalidates_the_frame() {
    let mut fixture = Fixture::new();
    let image = request();
    let state = fixture.open(&image).unwrap();
    let tab = image.selected().unwrap();
    let valid = |nav: &Navigation, state: &ServerState| tab.verify(nav, state, "dev").is_ok();
    assert!(valid(&fixture.nav, &state));
    let mut changed = state.clone();
    changed.layouts.get_mut("w").unwrap().select(&tab.anchor.id);
    assert!(!valid(&fixture.nav, &changed));
    let mut changed = state.clone();
    let layout = changed.layouts.get_mut("w").unwrap();
    layout.group(&tab.anchor.id, &tab.pane.id, Direction::Right);
    layout.select(&tab.pane.id);
    assert!(!valid(&fixture.nav, &changed));
    let mut changed = fixture.nav.clone();
    changed.panes.last_mut().unwrap().resource_id = fixture.nav.panes[1].resource_id.clone();
    assert!(!valid(&changed, &state));
    let mut changed = fixture.nav.clone();
    changed.panes.push(Pane {
        id: "another".into(),
        ..tab.pane.clone()
    });
    assert!(!valid(&changed, &state));
}
