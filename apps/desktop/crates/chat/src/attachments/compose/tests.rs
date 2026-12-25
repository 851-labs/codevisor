use super::*;

#[test]
fn both_photo_pickers_accept_camera_images_without_accepting_other_files() {
    for name in [
        "camera.HEIC",
        "portrait.heif",
        "web.avif",
        "image.PNG",
        "crop.tiff",
    ] {
        assert!(is_photo(name.as_ref()), "{name}");
    }
    for name in ["document.pdf", "movie.mp4", "image.jpg.txt", "no-extension"] {
        assert!(!is_photo(name.as_ref()), "{name}");
    }
}

#[test]
fn text_paste_falls_through_but_runner_attachments_never_start_uploads() {
    let mut clipboard = ClipboardItem::new_string("keep typing".into());
    let mut added = Vec::new();
    let mut paste =
        |item: &ClipboardItem, runner| paste_attachments(item, runner, |source| added.push(source));
    assert_eq!(paste(&clipboard, true), Ok(false));
    clipboard
        .entries
        .push(ClipboardEntry::Image(Image::empty()));
    assert!(paste(&clipboard, true).is_err());
    let path = PathBuf::from("example.txt");
    clipboard.entries.insert(
        0,
        ClipboardEntry::ExternalPaths(gpui::ExternalPaths(vec![path.clone()].into())),
    );
    assert!(paste(&clipboard, true).is_err());
    assert_eq!(paste(&clipboard, false), Ok(true));
    assert!(matches!(
        added.as_slice(),
        [Source::Path(file), Source::Image(..)] if file == &path
    ));
}
