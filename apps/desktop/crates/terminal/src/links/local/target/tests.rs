use super::*;

fn destination(scheme: &str, name: &str) -> String {
    let root = if cfg!(windows) {
        "C:/Users/Dev"
    } else {
        "tmp/work"
    };
    let authority = if scheme == "file" { "" } else { "file" };
    format!("{scheme}://{authority}/{root}/{name}")
}

#[test]
fn confirms_and_opens_the_same_document_even_with_spaces_and_unicode() {
    let url = destination("file", "r%C3%A9sum%C3%A9%20notes.txt");
    let target = Target::parse(&url).unwrap();
    assert_eq!(target.path.file_name().unwrap(), "résumé notes.txt");
    assert!(target.description().ends_with("résumé notes.txt"));
    assert_eq!(target.editor_url(), None);
    assert_eq!(
        Target::parse(&url.replace("file:///", "file://localhost/"))
            .unwrap()
            .path,
        target.path
    );
}

#[test]
fn editor_file_links_keep_the_requested_line_and_column_and_cannot_invoke_commands() {
    for scheme in ["vscode", "vscode-insiders", "cursor"] {
        for line in ["", ":15", ":15:6"] {
            let url = destination(scheme, &format!("a%20file.rs{line}"));
            let target = Target::parse(&url).unwrap();
            assert_eq!(target.path.file_name().unwrap(), "a file.rs");
            assert!(target.description().ends_with(&format!("a file.rs{line}")));
            assert_eq!(target.editor_url(), Some(url));
        }
    }
    for name in [
        "file:0",
        "a:1:2:3",
        "a:input",
        "a%3a43",
        "a%3Finput",
        "a%252Ffile",
    ] {
        assert!(
            Target::parse(&destination("vscode", name)).is_none(),
            "{name}"
        );
    }
}

#[test]
fn malformed_or_remote_addresses_cannot_become_local_files() {
    for target in [
        "file://remote.lan/doc.txt",
        "file://localhost:80/doc.txt",
        "file:////host/path",
        "file:/tmp/file",
        "file://user@localhost/doc",
        "file:///%2Fother/m",
        "file://./a.txt",
        "vscode://command/anything",
        "cursor://open/file",
        "vscode://file//host/path",
        "vscode://file@example.com/f",
        "codevisor://auth/callback",
        "command:foo",
        "javascript:alert(1)",
    ] {
        assert!(Target::parse(target).is_none(), "{target}");
    }
    for part in [
        "foo bar",
        "a%0Aurl",
        "a%00",
        "%",
        "%2",
        "%zz",
        "%ff",
        "%e2%80%ae",
        "a%2Fb",
        "a%5cb",
        "a?arg=other",
        "doc#target",
        "a\\b",
        "a%3Cfoo",
        "file%09name",
    ] {
        for scheme in ["file", "vscode"] {
            assert!(
                Target::parse(&destination(scheme, part)).is_none(),
                "{part}"
            );
        }
    }
    assert!(Target::parse(&destination("file", &"x".repeat(2050))).is_none());
}

#[test]
fn document_handling_excludes_launchers_even_after_extension_normalization() {
    for name in ["a.TXT", "a.Pdf", "a.png", "a.HEIC", "a.swift", "a.rs"] {
        assert!(document(Path::new(name)));
    }
    for name in [
        "a",
        "a.exe",
        "a.bat",
        "a.sh",
        "a.command",
        "a.desktop",
        "a.webloc",
        "a.URL",
        "a.js",
        "a.lnk",
        "a.txt.ps1",
    ] {
        assert!(!document(Path::new(name)));
    }
    for name in ["a.APP", "a.pkg", "a.workflow", "a.prefPane"] {
        assert!(!ordinary_folder(Path::new(name)));
    }
}

#[test]
fn only_existing_files_or_ordinary_folders_can_be_opened() {
    let dir = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
    fs::create_dir(&dir).unwrap();
    let open = |path: &Path| {
        Target::parse(Url::from_file_path(path).unwrap().as_str())
            .unwrap()
            .checked()
            .is_ok()
    };
    let file = dir.join("ordinary file.txt");
    assert!(open(&dir));
    assert!(!open(&file));
    fs::write(&file, "plain text").unwrap();
    assert!(open(&file));
    #[cfg(unix)]
    {
        use std::os::unix::fs::{PermissionsExt, symlink};
        let alias = dir.join("alias.txt");
        symlink(&file, &alias).unwrap();
        assert!(!open(&alias));
        fs::remove_file(alias).unwrap();
        fs::set_permissions(&file, fs::Permissions::from_mode(0o700)).unwrap();
        assert!(!open(&file));
    }
    fs::remove_file(file).unwrap();
    fs::remove_dir(dir).unwrap();
}

#[cfg(windows)]
#[test]
fn windows_network_paths_device_aliases_and_secondary_streams_are_rejected() {
    for path in [
        r"\\server\doc.txt",
        r"\\?\D:\file",
        r"C:\con.txt",
        r"C:\com2",
        r"C:\file:stream",
        r"C:\tmp.\a",
    ] {
        assert!(!local_path(path), "{path}");
    }
}
