use super::*;

fn scene() -> Attachment {
    Attachment {
        file_id: "model".into(),
        name: "Scene".into(),
        mime_type: "model/gltf-binary".into(),
        kind: "file".into(),
        size_bytes: 1024,
    }
}

#[test]
fn only_uploaded_files_receive_a_model_download_key() {
    let mut data = scene();
    let file = File::attachment(&data);
    let (key, kind) = ComposerFile::Uploaded(data.clone())
        .thumbnail_source()
        .unwrap();
    assert!(matches!(key, Thumbnail::Model(_)));
    assert_eq!(kind, Kind::Model);
    assert!(file.thumbnail_key() == key);
    let linked = File::named(file.source.clone(), file.name.clone());
    assert!(linked.thumbnail_key() != key);
    let workspace = File::named(
        Source::Path {
            path: "Scene.glb".into(),
            session: "chat".into(),
        },
        file.name.clone(),
    );
    assert!(workspace.visual().is_none());
    assert!(matches!(workspace.thumbnail_key(), Thumbnail::Media(_, _)));
    data.size_bytes = 0;
    assert!(ComposerFile::Uploaded(data).thumbnail_source().is_none());
}

#[test]
fn model_display_names_and_mime_types_cannot_switch_the_source() {
    for (name, mime) in [
        ("part.obj", "audio/mpeg"),
        ("animation.glb", "application/x-mpegURL"),
        ("part.fbx", "application/octet-stream"),
        ("sheet.stl", "model/obj"),
        ("scene.m3u8", "model/gltf-binary"),
        ("alias.glb", "text/html"),
    ] {
        let file = Attachment {
            name: name.into(),
            mime_type: mime.into(),
            ..scene()
        };
        assert!(ComposerFile::Uploaded(file).thumbnail_source().is_none());
    }
    let renamed = ComposerFile::Local {
        name: "part.obj".into(),
        mime_type: "model/obj".into(),
        path: std::env::temp_dir().join("original.md"),
    };
    assert!(renamed.thumbnail_source().is_none());
}
