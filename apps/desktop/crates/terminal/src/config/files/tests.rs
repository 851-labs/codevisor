use std::fs;

use super::*;
use crate::settings::ClipboardWrite;
use alacritty_terminal::{
    term::color::Colors,
    vte::ansi::{CursorShape, Rgb},
};

fn root(name: &str) -> PathBuf {
    Path::new(if cfg!(windows) {
        r"C:\fixture"
    } else {
        "/fixture"
    })
    .join(name)
}

fn environment(key: &str) -> Option<OsString> {
    match key {
        "HOME" => Some(root("home").into()),
        "XDG_CONFIG_HOME" => Some(root("xdg").into()),
        "LOCALAPPDATA" => Some(root("local").into()),
        _ => None,
    }
}

#[test]
fn macos_layers_app_support_after_xdg() {
    let support = root("home/Library/Application Support/com.mitchellh.ghostty");
    assert_eq!(
        config_directories("macos", false, environment),
        [root("xdg/ghostty"), support]
    );
}

#[test]
fn xdg_replaces_the_platform_default_and_relative_roots_never_select_the_working_directory() {
    for (os, fallback) in [
        ("linux", "home/.config/ghostty"),
        ("windows", "local/ghostty"),
    ] {
        assert_eq!(
            config_directories(os, false, environment),
            [root("xdg/ghostty")]
        );
        for xdg in [None, Some(""), Some("relative")] {
            let paths = config_directories(os, false, |key| match key {
                "XDG_CONFIG_HOME" => xdg.map(OsString::from),
                _ => environment(key),
            });
            assert_eq!(paths, [root(fallback)]);
        }
    }
    assert!(config_directories("macos", false, |_| None).is_empty());
}

#[test]
fn development_profiles_never_fall_through_to_private_config() {
    for debug in [true, false] {
        let paths = config_directories("macos", debug, |key| match key {
            "CODEVISOR_DESKTOP_DATA" => Some(root("profile").into()),
            "CODEVISOR_DESKTOP_WORKTREE" => Some("example".into()),
            "HOME" | "XDG_CONFIG_HOME" => panic!("private directory lookup"),
            _ => None,
        });
        assert_eq!(paths, [root("profile/ghostty")]);
    }
    let worktree = config_directories("macos", false, |key| match key {
        "CODEVISOR_DESKTOP_WORKTREE" => Some("example".into()),
        _ => environment(key),
    });
    assert!(worktree.is_empty());
    assert!(config_directories("linux", true, environment).is_empty());
}

#[test]
fn invalid_profile_roots_cannot_redirect_to_the_working_directory_or_home() {
    for profile in [
        PathBuf::new(),
        PathBuf::from("."),
        root("../another-profile"),
    ] {
        let paths = config_directories("macos", false, |key| match key {
            "CODEVISOR_DESKTOP_DATA" => Some(profile.clone().into()),
            _ => environment(key),
        });
        assert!(paths.is_empty());
    }
}

#[cfg(windows)]
#[test]
fn windows_does_not_probe_network_or_device_paths() {
    for path in [
        r"\\server\share",
        r"\\?\UNC\server\share",
        r"\\.\pipe\example",
    ] {
        let paths = config_directories("windows", false, |key| match key {
            "LOCALAPPDATA" => Some(path.into()),
            _ => None,
        });
        assert!(paths.is_empty());
    }
}

#[test]
fn test_and_fixture_runs_do_not_discover_user_or_profile_files() {
    assert!(directories(false).is_empty());
    for flag in [
        "CODEVISOR_BENTO_RENDER",
        "CODEVISOR_BENTO_NOTIFICATIONS",
        "CODEVISOR_APP_STORE_SCREENSHOTS",
    ] {
        let paths = config_directories("macos", true, |key| match key {
            "CODEVISOR_DESKTOP_DATA" => Some(root("profile").into()),
            _ if key == flag => Some("1".into()),
            _ => environment(key),
        });
        assert!(paths.is_empty());
    }
}

#[test]
fn layered_files_preserve_repeats_resets_and_last_valid_values_across_file_boundaries() {
    let settings = parse_files(
        [
            b"font-family = First\r\ncursor-style=bar\nclipboard-write=deny".as_slice(),
            b"\xef\xbb\xbffont-family = Second\ncursor-style=invalid\nselection-clear-on-copy=true",
            b"selection-clear-on-copy=\nclipboard-write=invalid\ncursor-style=underline",
            b"font-family=\"Third\"\ncommand=ignored\nconfig-file=ignored\nkeybind=clear",
        ],
        false,
        |_| unreachable!(),
    );
    assert_eq!(settings.font_families, ["First", "Second", "Third"]);
    assert_eq!(
        settings.term_config().default_cursor_style.shape,
        CursorShape::Underline
    );
    assert_eq!(settings.clipboard_write, ClipboardWrite::Deny);
    assert!(!settings.clear_on_copy);
}

#[test]
fn unsafe_or_invalid_files_are_skipped_in_full_and_a_fresh_load_can_reset_to_defaults() {
    let mut oversized = b"clipboard-write=allow\n".to_vec();
    oversized.resize(MAX_FILE_BYTES as usize + 1, b' ');
    let settings = parse_files(
        [
            b"clipboard-write=deny\nfont-family=Fallback".as_slice(),
            b"clipboard-write=allow\n\xff",
            b"clipboard-write=allow\n\0",
            &oversized,
            b"link-url=false",
        ],
        false,
        |_| unreachable!(),
    );
    assert_eq!(settings.clipboard_write, ClipboardWrite::Deny);
    assert_eq!(settings.font_families, ["Fallback"]);
    assert!(!settings.detect_urls);
    assert_eq!(
        parse_files([oversized.as_slice()], false, |_| unreachable!()),
        Settings::default()
    );
}

#[test]
fn only_the_last_theme_and_active_appearance_are_read_and_config_always_wins() {
    for (value, dark, expected) in [
        ("\"Summer Sky\"", true, "Summer Sky"),
        ("light:Day, dark:Night", true, "Night"),
        ("dark:Night, light:\"Day Sky\"", false, "Day Sky"),
        ("\"light:曙,dark:夜\"", false, "曙"),
    ] {
        let legacy = b"theme=Old\npalette=1=#010203\nselection-background=#aabbcc";
        let config = format!("\u{feff}theme = {value}\r\nselection-foreground=");
        let settings = parse_files([legacy.as_slice(), config.as_bytes()], dark, |name| {
            assert_eq!(name, expected);
            Some(
                "palette=1=#102030\npalette=255=#abc123\nselection-background=#000000\n\
                  selection-foreground=ffeeaa\nfont-family=Other\ncursor-style=bar\n\
                  clipboard-write=deny\nmouse-reporting=false\nconfig-file=Other\ntheme=Nested"
                    .into(),
            )
        });
        let colors = settings.colors(Colors::default());
        assert_eq!(colors[1], Some(Rgb { r: 1, g: 2, b: 3 }));
        assert_eq!(
            colors[255],
            Some(Rgb {
                r: 0xab,
                g: 0xc1,
                b: 0x23
            })
        );
        assert_eq!(
            settings.selection_background,
            Some(Rgb {
                r: 0xaa,
                g: 0xbb,
                b: 0xcc
            })
        );
        assert_eq!(settings.selection_foreground, None);
        assert!(settings.font_families.is_empty());
        assert!(settings.mouse_reporting);
        assert_eq!(settings.clipboard_write, ClipboardWrite::Allow);
        assert_eq!(
            settings.term_config().default_cursor_style.shape,
            CursorShape::Block
        );
    }
}

#[test]
fn resets_unsafe_names_and_malformed_pairs_never_issue_theme_reads() {
    let long = "x".repeat(256);
    for value in [
        "",
        ".",
        "..",
        "../escape",
        r"..\escape",
        "nested/other",
        "/absolute",
        "~/outside",
        r"C:\absolute",
        r"\\server\share",
        "name:stream",
        "name.",
        "bad\tname",
        "CON",
        "lpt2.txt",
        "nul .ghostty",
        "a*",
        &long,
        "light:day",
        "light:day,dark:",
        "dark:one,dark:two",
        "light:day,dark:night,other:extra",
        "light:../other,dark:night",
    ] {
        let config = format!("theme=Old\ntheme={value}\nclipboard-write=deny");
        let settings = parse_files([config.as_bytes()], true, |name| {
            panic!("unexpected theme {name}")
        });
        assert_eq!(settings.clipboard_write, ClipboardWrite::Deny);
    }
}

struct Profile(PathBuf);

impl Profile {
    fn new() -> Self {
        let path = env::temp_dir().join(format!("codevisor-terminal-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&path).unwrap();
        Self(path)
    }

    fn write(&self, name: &str, data: impl AsRef<[u8]>) {
        let path = self.0.join(name);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, data).unwrap();
    }

    fn load(&self, dark: bool) -> Settings {
        let dirs = config_directories("macos", true, |key| match key {
            "CODEVISOR_DESKTOP_DATA" => Some(self.0.join("profile").into()),
            "HOME" | "XDG_CONFIG_HOME" => panic!("private directory lookup"),
            _ => None,
        });
        load(&dirs, dark)
    }
}

impl Drop for Profile {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[test]
fn named_themes_follow_config_directory_priority_without_merging_multiple_matches() {
    let fixture = Profile::new();
    let dirs = [
        fixture.0.join("xdg/ghostty"),
        fixture.0.join("support/ghostty"),
    ];
    fixture.write("xdg/ghostty/config", "theme=Day");
    fixture.write("xdg/ghostty/themes/Day", "selection-foreground=#030201");
    assert_eq!(
        load(&dirs, false).selection_foreground,
        Some(Rgb { r: 3, g: 2, b: 1 })
    );
    fixture.write("support/ghostty/themes/Day", "selection-background=#010203");
    let settings = load(&dirs, false);
    assert_eq!(settings.selection_foreground, None);
    assert_eq!(
        settings.selection_background,
        Some(Rgb { r: 1, g: 2, b: 3 })
    );
}

#[test]
fn profile_reloads_reselect_the_theme_and_drop_missing_or_invalid_colors() {
    let fixture = Profile::new();
    fixture.write("profile/ghostty/config", "theme=Old\nfont-family=One");
    fixture.write(
        "profile/ghostty/config.ghostty",
        "theme=light:Day,dark:Night\nfont-family=Two",
    );
    let night = "profile/ghostty/themes/Night";
    fixture.write(night, "selection-background=#123456");
    let settings = fixture.load(true);
    assert_eq!(settings.font_families, ["One", "Two"]);
    assert_eq!(
        settings.selection_background,
        Some(Rgb {
            r: 0x12,
            g: 0x34,
            b: 0x56
        })
    );
    assert_eq!(fixture.load(false).selection_background, None);
    assert!(!fixture.0.join("profile/ghostty/themes/Day").exists());
    fixture.write(night, "selection-background=050403");
    assert_eq!(
        fixture.load(true).selection_background,
        Some(Rgb { r: 5, g: 4, b: 3 })
    );
    fixture.write(night, b"selection-background=050403\n\xff");
    assert_eq!(fixture.load(true).selection_background, None);
    fixture.write(night, b"selection-background=050403\n\0");
    assert_eq!(fixture.load(true).selection_background, None);
    fixture.write(
        night,
        format!(
            "selection-background=050403\n{}",
            " ".repeat(MAX_FILE_BYTES as usize)
        ),
    );
    assert_eq!(fixture.load(true).selection_background, None);
}

#[cfg(unix)]
#[test]
fn discovery_rejects_redirected_profile_directories_and_theme_files() {
    use std::os::unix::fs::symlink;

    let fixture = Profile::new();
    fixture.write("outside/ghostty/config", "theme=Test\nfont-family=Outside");
    fixture.write("outside/ghostty/themes/Test", "selection-background=abcdef");
    let outside = fixture.0.join("outside");
    let profile = fixture.0.join("profile");
    symlink(&outside, &profile).unwrap();
    assert_eq!(fixture.load(false), Settings::default());
    fs::remove_file(&profile).unwrap();
    fs::create_dir(&profile).unwrap();
    let ghostty = profile.join("ghostty");
    symlink(outside.join("ghostty"), &ghostty).unwrap();
    assert_eq!(fixture.load(false), Settings::default());
    fixture.write("first/ghostty/config", "theme=Test");
    let dirs = [fixture.0.join("first/ghostty"), ghostty.clone()];
    assert_eq!(load(&dirs, false).selection_background, None);
    fs::remove_file(&ghostty).unwrap();
    fixture.write("profile/ghostty/config", "theme=Test");
    let themes = ghostty.join("themes");
    let target = outside.join("ghostty/themes");
    symlink(&target, &themes).unwrap();
    assert_eq!(fixture.load(false).selection_background, None);
    fs::remove_file(&themes).unwrap();
    fs::create_dir(&themes).unwrap();
    symlink(target.join("Test"), themes.join("Test")).unwrap();
    assert_eq!(fixture.load(false).selection_background, None);
    fs::remove_file(themes.join("Test")).unwrap();
    fs::hard_link(target.join("Test"), themes.join("Test")).unwrap();
    assert_eq!(fixture.load(false).selection_background, None);
}
