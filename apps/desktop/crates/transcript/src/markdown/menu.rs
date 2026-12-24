use crate::{OpenMarkdownLink, TranscriptPane, media};
use desktop_browser::{BrowserLink, BrowserLinkDestination as Destination};
use gpui::WeakEntity;
use gpui_component::menu::{PopupMenu, PopupMenuItem};
use gpui_kit_assets::IconName;

const DESTINATIONS: [(&str, IconName, Destination); 3] = [
    (
        "Open Link in New Tab",
        IconName::SquarePlus,
        Destination::ForegroundTab,
    ),
    (
        "Open Link in New Window",
        IconName::PanelsTopLeft,
        Destination::Window,
    ),
    (
        "Open Link in Split",
        IconName::Columns2,
        Destination::SplitRight,
    ),
];

pub(super) fn web_address(target: &str) -> Option<String> {
    let address = BrowserLink::parse(target)?.into_address();
    (!address.starts_with(media::ATTACHMENTS)).then_some(address)
}

pub(super) fn web_links(
    mut menu: PopupMenu,
    in_app: Option<&WeakEntity<TranscriptPane>>,
    url: String,
) -> PopupMenu {
    if let Some(owner) = in_app {
        for (label, icon, destination) in DESTINATIONS {
            let owner = owner.clone();
            let event = OpenMarkdownLink {
                url: url.clone(),
                destination,
            };
            menu = menu.item(
                PopupMenuItem::new(label)
                    .icon(icon)
                    .on_click(move |_, _, cx| {
                        let _ = owner.update(cx, |_, cx| cx.emit(event.clone()));
                    }),
            );
        }
        menu = menu.separator();
    }
    let address = url.clone();
    menu.item(
        PopupMenuItem::new("Open Link in Default Browser")
            .icon(IconName::Globe)
            .on_click(move |_, _, cx| cx.open_url(&url)),
    )
    .separator()
    .item(
        PopupMenuItem::new("Copy Link Address")
            .icon(IconName::Link)
            .on_click(move |_, _, cx| media::copy_text(address.clone(), cx)),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn browser_destinations_keep_the_path_query_and_fragment_and_exclude_internal_links() {
        let url = "https://example.org/folder/a%20b?view=one#section";
        assert_eq!(web_address(url).as_deref(), Some(url));
        assert_eq!(
            web_address("http://localhost:8100").as_deref(),
            Some("http://localhost:8100/")
        );
        for target in [
            "https://ATTACHMENTS.codevisor.invalid/id?name=a.txt",
            "codevisor-quote:1",
            "file:///example.md",
            "src/lib.rs#L2",
            "#heading",
            "javascript:alert(1)",
            "mailto:example@example.org",
        ] {
            assert!(web_address(target).is_none(), "{target}");
        }
    }
}
