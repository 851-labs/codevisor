use super::{App, Task, Weak, Window, skip_type};
use objc2_app_kit::NSPasteboard;

pub(super) struct System;

impl System {
    pub fn supported(_: &Window) -> bool {
        true
    }

    pub fn new(_: &mut App) -> Option<Self> {
        Some(Self)
    }

    pub fn version(&self) -> Option<u64> {
        NSPasteboard::generalPasteboard()
            .changeCount()
            .try_into()
            .ok()
    }

    pub fn read(
        &self,
        version: u64,
        _: Weak<()>,
        limit: usize,
        _: &mut App,
    ) -> Task<Option<String>> {
        Task::ready(self.plain(version, limit))
    }

    fn plain(&self, version: u64, limit: usize) -> Option<String> {
        let board = NSPasteboard::generalPasteboard();
        let types = board.types()?;
        let mut plain = None;
        for kind in types.iter() {
            let name = kind.to_string();
            if skip_type(&name) {
                return None;
            }
            if name == "public.utf8-plain-text" {
                plain = Some(kind);
            }
        }
        if self.version()? != version {
            return None;
        }
        let kind = plain?;
        let text = board.stringForType(&kind)?;
        if text.len() > limit || self.version()? != version {
            return None;
        }
        Some(text.to_string())
    }
}
