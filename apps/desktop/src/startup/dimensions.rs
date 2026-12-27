use desktop_ui::Dimensions;
use gpui::App;

const EMBEDDED: &[u8] = include_bytes!("../../dimensions.json");

fn parse(bytes: &[u8]) -> Option<Dimensions> {
    serde_json::from_slice::<Dimensions>(bytes)
        .ok()
        .filter(Dimensions::valid)
}

pub(super) fn install(cx: &mut App) {
    let initial = parse(EMBEDDED).expect("invalid desktop dimensions");
    cx.set_global(initial);
    #[cfg(debug_assertions)]
    if let Some(path) = std::env::var_os("CODEVISOR_DESKTOP_LIVE_LAYOUT") {
        watch(path.into(), initial, cx);
    }
}

#[cfg(debug_assertions)]
fn watch(path: std::path::PathBuf, mut current: Dimensions, cx: &mut App) {
    use std::{io::Read, time::Duration};
    let (tx, mut rx) = tokio::sync::watch::channel(current);
    desktop_core::spawn(async move {
        let mut previous = Vec::new();
        loop {
            let file = path.clone();
            let read = tokio::task::spawn_blocking(move || {
                let mut bytes = Vec::new();
                let meta = file.symlink_metadata().ok()?;
                if !meta.is_file() || meta.len() > 4096 {
                    return None;
                }
                std::fs::File::open(file)
                    .ok()?
                    .take(4097)
                    .read_to_end(&mut bytes)
                    .ok()?;
                Some(bytes)
            });
            if let Ok(Some(bytes)) = read.await
                && bytes != previous
            {
                previous = bytes;
                match parse(&previous) {
                    Some(next) if next != current => {
                        current = next;
                        if tx.send(next).is_err() {
                            break;
                        }
                    }
                    None => eprintln!("Ignored invalid desktop dimensions"),
                    _ => {}
                }
            }
            tokio::select! {
                _ = tx.closed() => break,
                _ = tokio::time::sleep(Duration::from_millis(200)) => {}
            }
        }
    });
    cx.spawn(async move |cx| {
        while rx.changed().await.is_ok() {
            let next = *rx.borrow_and_update();
            cx.update(|cx| {
                cx.set_global(next);
                cx.refresh_windows();
            });
        }
    })
    .detach();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn embedded_dimensions_cover_every_required_control() {
        assert!(parse(EMBEDDED).is_some());
    }

    #[test]
    fn transcript_spacing_preserves_fractions_and_rejects_unsafe_margins() {
        let mut source: serde_json::Value = serde_json::from_slice(EMBEDDED).unwrap();
        for key in ["paragraphGap", "listGap", "codeGap"] {
            source["transcript"][key] = 6.25.into();
            assert!(parse(&serde_json::to_vec(&source).unwrap()).is_some());
            for invalid in [-0.5, 1000.] {
                source["transcript"][key] = invalid.into();
                assert!(parse(&serde_json::to_vec(&source).unwrap()).is_none());
            }
            source["transcript"][key] = 6.25.into();
        }
        let metrics = parse(&serde_json::to_vec(&source).unwrap())
            .unwrap()
            .transcript;
        assert_eq!(
            [metrics.paragraph_gap, metrics.list_gap, metrics.code_gap],
            [6.25; 3]
        );
    }

    #[test]
    fn typography_changes_require_a_complete_readable_line_box() {
        let mut source: serde_json::Value = serde_json::from_slice(EMBEDDED).unwrap();
        source["transcript"]["codeSize"] = 18.into();
        source["transcript"]["codeLineHeight"] = 16.into();
        assert!(parse(source.to_string().as_bytes()).is_none());
        source["transcript"]["codeLineHeight"] = 22.into();
        let layout = parse(source.to_string().as_bytes()).unwrap();
        assert_eq!(layout.transcript.code_size, 18.);
        assert_eq!(layout.transcript.code_line_height, 22.);
        source["transcript"]["listIndent"] = (-10).into();
        assert!(parse(source.to_string().as_bytes()).is_none());
    }

    #[test]
    fn bad_edits_are_rejected_as_a_unit() {
        let mut source: serde_json::Value = serde_json::from_slice(EMBEDDED).unwrap();
        source["composerGap"] = 6.into();
        assert_eq!(
            parse(source.to_string().as_bytes()).unwrap().composer_gap,
            6.
        );
        for (name, value) in [("panelButton", 0), ("launchWidth", 99999), ("typo", 2)] {
            let mut edit = source.clone();
            edit[name] = value.into();
            assert!(parse(edit.to_string().as_bytes()).is_none());
        }
        assert!(parse(&EMBEDDED[..EMBEDDED.len() / 2]).is_none());
    }
}
