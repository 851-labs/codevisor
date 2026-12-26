use super::{File, Link, attachment_name, fragment_line, in_document, leaf, link};
use crate::{TranscriptPane, model::Turn, pictures::Source, rows::Line, viewer::Viewer};

pub(super) enum Destination {
    File(File),
    Folder(String),
    External(String),
}

enum Location<'a> {
    Session,
    Document(&'a str),
    Device,
}

impl File {
    pub(crate) fn session_path(session: &str, path: &str, line: Option<u32>) -> Option<Self> {
        if session.is_empty() {
            return None;
        }
        let name = leaf(path)?.to_owned();
        let source = Source::Path {
            path: path.to_owned(),
            session: session.to_owned(),
        };
        let mut file = Self::named(source, name);
        file.line = line;
        Some(file)
    }
}

impl TranscriptPane {
    pub(crate) fn inline_file(&self, row: &str, target: &str) -> Option<File> {
        if self.media.viewer.is_some() {
            return None;
        }
        match self.link_destination(row, target)? {
            Destination::File(file) => Some(file),
            _ => None,
        }
    }

    pub(super) fn link_destination(&self, row: &str, target: &str) -> Option<Destination> {
        let viewer = self.media.viewer.as_ref();
        let location = if viewer.is_some_and(Viewer::on_device) {
            Location::Device
        } else if let Some(path) = viewer.and_then(Viewer::document_path) {
            Location::Document(path)
        } else {
            Location::Session
        };
        resolve(target, &self.session_id, location, || {
            let message = self
                .rows
                .iter()
                .find(|line| line.id() == row)
                .and_then(Line::message)?;
            Some(&message.turn)
        })
    }
}

fn resolve<'a>(
    target: &str,
    session: &str,
    location: Location<'_>,
    turn: impl FnOnce() -> Option<&'a Turn>,
) -> Option<Destination> {
    let target = target.trim();
    let mut file = match link(target) {
        Some(Link::External(url)) => return Some(Destination::External(url)),
        _ if matches!(location, Location::Device) => return None,
        Some(Link::File { path, line }) => {
            let path = match location {
                Location::Document(document) => in_document(document, &path)?,
                _ => path,
            };
            return match File::session_path(session, &path, line) {
                Some(file) => Some(Destination::File(file)),
                None if session.is_empty() => None,
                None => Some(Destination::Folder(path)),
            };
        }
        Some(Link::Attachment(id)) => {
            let source = Source::File(id);
            turn()
                .and_then(|turn| {
                    turn.projection()
                        .files
                        .iter()
                        .find(|file| file.source == source)
                })
                .cloned()
                .unwrap_or_else(|| {
                    File::named(
                        source,
                        attachment_name(target).unwrap_or_else(|| "Attachment".into()),
                    )
                })
        }
        None => {
            let uri = target.split('#').next()?;
            if uri.starts_with("data:") {
                let Source::Inline(data) = Source::markdown(uri)? else {
                    return None;
                };
                File::inline(data)
            } else {
                turn()?.projection().embedded(uri)?.clone()
            }
        }
    };
    file.line = fragment_line(target);
    Some(Destination::File(file))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{api::Item, tests::assistant};
    use serde_json::json;

    #[test]
    fn workspace_links_keep_line_numbers_out_of_the_session_file_request() {
        for (location, target, path, line) in [
            (Location::Session, "Beta.txt#L3", "Beta.txt", 3),
            (Location::Session, "src/lib.rs:52:1", "src/lib.rs", 52),
            (
                Location::Document("/repo/docs/Review.md"),
                "../images/a%20b.png#L7-L9",
                "/repo/images/a b.png",
                7,
            ),
        ] {
            let Some(Destination::File(file)) = resolve(target, "guest+1", location, || None)
            else {
                panic!("expected a session file for {target}");
            };
            assert_eq!(file.target().as_deref(), Some(path));
            assert_eq!(file.line, Some(line));
            assert_eq!(
                file.source.url().unwrap(),
                format!(
                    "/v1/fs/file?path={}&sessionId=guest%2B1",
                    desktop_core::segment(path)
                )
            );
        }
        assert!(
            matches!(resolve("docs/", "guest", Location::Session, || None), Some(Destination::Folder(path)) if path == "docs/")
        );
    }

    #[test]
    fn generated_image_links_use_the_clicked_turns_metadata_and_each_occurrences_line() {
        let mut turn = Turn::new(serde_json::from_value(assistant("answer", 1)).unwrap());
        turn.live(
            1,
            &json!({
                "sessionUpdate":"tool_call_update","kind":"image_generation","toolCallId":"gen",
                "status":"completed","rawOutput":{"attachment":{
                    "fileId":"art + 1","name":"new.png","sizeBytes":123,"mimeType":"image/png"
                }}
            }),
        )
        .unwrap();
        let target = "https://attachments.codevisor.invalid/art%20%2B%201?name=stale.pdf#L6-L8";
        let Some(Destination::File(file)) =
            resolve(target, "chat", Location::Session, || Some(&turn))
        else {
            panic!()
        };
        let image = file.image_attachment().unwrap();
        assert_eq!(image.file_id, "art + 1");
        assert_eq!(image.name, "new.png");
        assert_eq!(image.mime_type, "image/png");
        assert_eq!(image.size_bytes, 123);
        assert_eq!(file.line, Some(6));
        assert_eq!(file.source.url().unwrap(), "/v1/files/art%20%2B%201");
        let Some(Destination::File(unlisted)) = resolve(
            "https://attachments.codevisor.invalid/art%20%2B%201?name=other.png#L42",
            "chat",
            Location::Session,
            || None,
        ) else {
            panic!()
        };
        assert_eq!(unlisted.name, "other.png");
        assert_eq!(unlisted.line, Some(42));
        assert!(unlisted.image_attachment().is_none());
    }

    #[test]
    fn embedded_references_and_direct_data_links_keep_the_same_original() {
        let uri = "data:image/png;base64,iVBORw0KGgo=";
        let turn = Turn::new(Item {
            role: "assistant".into(),
            text: format!("| Plot |\n| --- |\n| ![Chart]({uri}) |"),
            ..Item::default()
        });
        for target in [uri, "codevisor-embedded:0"] {
            let Some(Destination::File(file)) =
                resolve(target, "chat", Location::Session, || Some(&turn))
            else {
                panic!()
            };
            assert_eq!(file.source, Source::Inline(uri.into()));
            assert_eq!(file.name, "Image.png");
            assert_eq!(file.target(), None);
        }
        for target in [
            "codevisor-embedded:1",
            "data:text/plain;base64,YQ==",
            "codevisor-quote:0",
        ] {
            assert!(resolve(target, "chat", Location::Session, || Some(&turn)).is_none());
        }
    }

    #[test]
    fn device_documents_cannot_turn_links_into_machine_reads_and_web_links_stay_external() {
        for target in [
            "plot.png",
            "file:///tmp/plot.png",
            "https://attachments.codevisor.invalid/id?name=plot.png",
            "data:image/png;base64,QQ==",
        ] {
            assert!(
                resolve(target, "chat", Location::Device, || None).is_none(),
                "{target}"
            );
        }
        let web = "https://example.org/photo.png?size=2#L4";
        for origin in [Location::Device, Location::Session] {
            assert!(
                matches!(resolve(web, "chat", origin, || None), Some(Destination::External(url)) if url == web)
            );
        }
    }
}
