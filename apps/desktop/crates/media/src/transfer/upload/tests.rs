use super::*;
use std::{fs, io::Read};

#[test]
fn folder_uploads_only_visit_the_original_selection() -> Result<()> {
    let scratch = tempfile::tempdir()?;
    let root = scratch.path().join("Drop");
    let destination = root.join("Here");
    fs::create_dir_all(&destination)?;
    fs::write(root.join("Memo.txt"), b"hello")?;
    fs::write(root.join(".DS_Store"), b"metadata")?;
    let plan = Upload::scan(vec![root.clone()], "/dest")?;
    fs::create_dir(destination.join("Drop"))?;
    fs::write(root.join("Later.txt"), b"other")?;
    assert_eq!(plan.items.len(), 3);
    assert_eq!(plan.items[0].name(), "Drop");
    assert_eq!(plan.items[0].parent, None);
    assert_eq!(plan.items[1].name(), "Here");
    assert_eq!(plan.items[1].parent, Some(0));
    assert_eq!(plan.items[2].name(), "Memo.txt");
    plan.items[0].verify()?;
    plan.items[1].verify()?;
    let mut data = String::new();
    plan.items[2].open()?.read_to_string(&mut data)?;
    assert_eq!(data, "hello");
    Ok(())
}

#[test]
fn changed_files_are_rejected_before_sending_the_content() -> Result<()> {
    let scratch = tempfile::tempdir()?;
    let file = scratch.path().join("Selected");
    fs::write(&file, b"old")?;
    let plan = Upload::scan(vec![file.clone()], "/dest")?;
    fs::write(&file, b"different bytes")?;
    assert!(plan.items[0].open().is_err());
    fs::remove_file(&file)?;
    fs::create_dir(&file)?;
    assert!(plan.items[0].open().is_err());
    Ok(())
}

#[test]
fn invalid_or_missing_sources_reject_the_whole_batch_before_remote_setup() -> Result<()> {
    let scratch = tempfile::tempdir()?;
    let file = scratch.path().join("good");
    fs::write(&file, b"ok")?;
    assert!(Upload::scan(vec![file, scratch.path().join("missing")], "/dest").is_err());
    assert!(Upload::scan(Vec::new(), "/dest").is_err());
    Ok(())
}

#[cfg(unix)]
#[test]
fn symlinks_and_redirected_parent_folders_are_not_sources() -> Result<()> {
    use std::os::unix::fs::symlink;
    let scratch = tempfile::tempdir()?;
    let dir = scratch.path().join("Folder");
    fs::create_dir(&dir)?;
    fs::write(dir.join("hello"), b"data")?;
    let plan = Upload::scan(vec![dir.clone()], "/dest")?;
    let other = scratch.path().join("other");
    fs::rename(&dir, &other)?;
    symlink(&other, &dir)?;
    assert!(plan.items[0].verify().is_err());
    assert!(plan.items[1].open().is_err());
    assert!(Upload::scan(vec![dir], "/dest").is_err());
    symlink(&other, other.join("loop"))?;
    assert!(Upload::scan(vec![other], "/dest").is_err());
    Ok(())
}

#[test]
fn machine_created_folders_are_the_requested_name_or_a_numbered_sibling() {
    for returned in ["/a/one", "/a/one 2", "/a/one 10000"] {
        assert!(kept_both("/a/one", returned));
    }
    for returned in [
        "/other",
        "/a/two",
        "/a/one/extra",
        "/a/one 1",
        "/a/one 02",
        "/a/one 10001",
        "/A/one",
    ] {
        assert!(!kept_both("/a/one", returned));
    }
    assert!(kept_both(r"C:\Work\One", "c:/work/One 5"));
    assert!(!kept_both(r"C:\Work\One", "D:/work/One 5"));
}

#[test]
fn preserve_empty_folders_and_top_level_drop_order() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let dir = temp.path().join("B");
    fs::create_dir_all(dir.join("empty").join("nested"))?;
    let file = temp.path().join("A");
    fs::write(&file, b"test")?;
    let plan = Upload::scan(vec![dir, file], r"C:\dest")?;
    assert_eq!(plan.folder, r"C:\dest");
    let items = plan
        .items
        .iter()
        .map(|item| (item.name(), item.parent, item.folder()))
        .collect::<Vec<_>>();
    assert_eq!(
        items,
        [
            ("B", None, true),
            ("empty", Some(0), true),
            ("nested", Some(1), true),
            ("A", None, false)
        ]
    );
    Ok(())
}

#[cfg(unix)]
#[test]
fn unix_sources_must_also_be_valid_on_the_target() -> Result<()> {
    let scratch = tempfile::tempdir()?;
    let file = scratch.path().join("COM1.txt");
    fs::write(&file, b"ok")?;
    assert!(Upload::scan(vec![file.clone()], "/dest").is_ok());
    assert!(Upload::scan(vec![file], r"C:\dest").is_err());
    Ok(())
}
