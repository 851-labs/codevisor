use super::Automation;
use desktop_core::Client;
use desktop_media::tool_icons::{self, ToolIcon};
use desktop_ui::icon;
use gpui::{AnyElement, IntoElement};
use gpui_kit_assets::IconName;

const SIDE: f32 = 16.;

impl Automation {
    pub(super) fn artwork(&self, client: &Client) -> AnyElement {
        if self.schedule() || self.symbol_name.as_deref() == Some("clock") {
            return icon(IconName::Clock, SIDE).into_any_element();
        }
        let source = ToolIcon::mcp(&self.plugin, None);
        tool_icons::view(client, source.as_ref(), IconName::Puzzle, SIDE).into_any_element()
    }
}
