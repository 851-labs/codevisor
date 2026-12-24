use gpui::{ClipboardEntry, ClipboardItem, ExternalPaths};
use std::path::PathBuf;
use url::Url;

fn local_file(line: &str) -> Option<PathBuf> {
    let payload = line
        .strip_prefix("file:///")
        .or_else(|| line.strip_prefix("file://localhost/"))?;
    if payload.is_empty()
        || payload.starts_with('/')
        || line.contains(['\\', '\0', '?', '#'])
        || payload.split('/').any(|part| {
            let decoded = percent_encoding::percent_decode_str(part)
                .decode_utf8()
                .ok();
            decoded.is_none_or(|text| {
                matches!(text.as_ref(), "." | "..")
                    || text.contains(['/', '\\'])
                    || text.chars().any(char::is_control)
            })
        })
    {
        return None;
    }
    let url = Url::parse(line).ok()?;
    let path = url.to_file_path().ok()?;
    (path.is_absolute() && path.file_name().is_some()).then_some(path)
}

fn files(bytes: &[u8]) -> Option<ClipboardItem> {
    let paths: Vec<_> = std::str::from_utf8(bytes)
        .ok()?
        .lines()
        .filter(|line| !line.starts_with('#') && !line.is_empty())
        .map(local_file)
        .collect::<Option<_>>()?;
    (!paths.is_empty()).then(|| ClipboardItem {
        entries: vec![ClipboardEntry::ExternalPaths(ExternalPaths(paths.into()))],
    })
}

#[cfg(target_os = "linux")]
pub fn request(cx: &mut gpui::App) -> Option<impl Future<Output = Option<ClipboardItem>> + use<>> {
    use gtk::gdk;
    let pump = desktop_ui::x11::pump(cx).ok()?;
    let target = gdk::Atom::intern("text/uri-list");
    let (send, read) = tokio::sync::oneshot::channel();
    gtk::Clipboard::get(&gdk::SELECTION_CLIPBOARD).request_contents(
        &target,
        move |_, selection| {
            let item = (selection.data_type() == target
                && (1..=131_072).contains(&selection.length()))
            .then(|| files(&selection.data()))
            .flatten();
            let _ = send.send(item);
        },
    );
    let wait = cx
        .background_executor()
        .timer(std::time::Duration::from_secs(2));
    Some(async move {
        let _pump = pump;
        tokio::select! {
            result=read => result.ok().flatten(),
            _=wait => None,
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn copied_file_list_preserves_order_and_escaped_filenames() {
        let item=files(b"# selections\r\nfile:///home/me/first%20file.md\r\nfile://localhost/home/me/notes%23two.txt\r\n").unwrap();
        let [ClipboardEntry::ExternalPaths(paths)] = item.entries() else {
            panic!("Expected file list")
        };
        assert_eq!(
            paths.paths(),
            [
                PathBuf::from("/home/me/first file.md"),
                PathBuf::from("/home/me/notes#two.txt")
            ]
        );
    }

    #[test]
    fn ignore_nonlocal_ambiguous_or_mixed_data() {
        for item in [
            "/home/me/notes.txt",
            "https://example.com/photo",
            "file://host/tmp/a",
            "file:relative",
            "file:////share/tmp",
            "file:///tmp/../a",
            "file:///tmp/%2e%2E/b",
            "file:///tmp/a%2fb",
            "file:///tmp/b%00.txt",
            "file:///tmp/b%0a.txt",
            "file:///tmp/a?session=1",
            "file:///tmp/a#id",
            "file:///tmp/ok\nfile://elsewhere/sample",
        ] {
            assert!(files(item.as_bytes()).is_none(), "{item}");
        }
    }
}
