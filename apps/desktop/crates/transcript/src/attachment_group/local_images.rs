use super::Group;
use crate::{
    media::File,
    model::History,
    pictures::Source,
    rows::{Disclosure, Line, timeline},
    tests::{assistant, page},
};
use serde_json::json;

fn local(path: &str, session: &str) -> File {
    File::named(
        Source::Path {
            path: path.into(),
            session: session.into(),
        },
        path.into(),
    )
}

fn rows(markdown: &str, streaming: bool, attached: bool) -> Vec<Line> {
    let mut item = assistant("response", 1);
    item["text"] = markdown.into();
    item["isGenerating"] = streaming.into();
    if attached {
        item["attachments"] =
            json!([{"fileId":"f","name":"saved.png","mimeType":"image/png","kind":"image"}]);
    }
    let mut history = History::default();
    history.snapshot(page(vec![item], 0, None));
    timeline(&history, &Disclosure::default())
}

#[test]
fn settled_image_paths_cycle_once_in_reply_order_with_the_click_session() {
    let rows = rows(
        "![Left](Left.png) ![Right](Right.png) ![Again](Left.png)",
        false,
        false,
    );
    let mut group = Group::new(
        local("Left.png", "which chat"),
        rows[0].id(),
        &rows,
        "which chat",
    );
    assert_eq!(group.position().as_deref(), Some("1 of 2"));
    assert!(group.step(-1));
    assert_eq!(
        group.current().source.url().unwrap(),
        "/v1/fs/file?path=Right.png&sessionId=which%20chat"
    );
    assert!(group.step(1));
    assert_eq!(group.current().name, "Left.png");
}

#[test]
fn only_real_markdown_images_participate_and_no_machine_files_enter_auto_previews() {
    let text = "![A](a.png) [B](b.png) ![TXT](x.txt) ![web](https://example.com/file.png) ![share](//server/share.png) \x60![literal](c.jpg)\x60\n\n~~~\n![fenced](d.svg)\n~~~\n\n![Z][key]\n\n[key]: <dir/e f.png>";
    let rows = rows(text, false, false);
    assert!(
        rows[0]
            .message()
            .unwrap()
            .turn
            .projection()
            .files
            .is_empty()
    );
    let mut group = Group::new(local("a.png", "session"), rows[0].id(), &rows, "session");
    assert_eq!(group.position().as_deref(), Some("1 of 2"));
    assert!(group.step(1));
    assert_eq!(group.current().name, "e f.png");
}

#[test]
fn streaming_paths_and_other_sessions_do_not_create_local_navigation() {
    let text = "![A](a.png) ![B](b.png)\n\n![saved](https://attachments.codevisor.invalid/f)";
    let current = rows(text, true, true);
    let file = current[0].message().unwrap().turn.projection().files[0].clone();
    assert!(!Group::new(file, current[0].id(), &current, "one").can_page());
    let settled = rows(text, false, true);
    assert!(!Group::new(local("a.png", "other"), settled[0].id(), &settled, "one").can_page());
    let saved = settled[0].message().unwrap().turn.projection().files[0].clone();
    assert!(!Group::new(saved, settled[0].id(), &settled, "").can_page());
}

#[test]
fn local_images_join_saved_and_inline_images_without_losing_the_clicked_anchor() {
    let rows = rows(
        "![A](a.png) ![saved](https://attachments.codevisor.invalid/f)\n\n![Drawing](data:image/svg+xml;base64,PHN2Zy8+)\n\n| Table |\n|---|\n| ![table](b.png#L4) |",
        false,
        true,
    );
    let mut file = local("b.png", "s");
    file.line = Some(31);
    let mut group = Group::new(file, rows[0].id(), &rows, "s");
    assert_eq!(group.position().as_deref(), Some("4 of 4"));
    group.step(-1);
    assert!(matches!(group.current().source, Source::Inline(_)));
    group.step(-1);
    assert_eq!(group.current().name, "saved.png");
    group.step(2);
    assert_eq!(group.current().line, Some(31));
}
