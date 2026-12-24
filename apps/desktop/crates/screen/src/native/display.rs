use crate::session::Updates;
use serde_json::{Value, json};

#[derive(Default)]
pub(super) struct Display {
    available: bool,
    requested: Option<Value>,
}

impl Display {
    pub fn request(&mut self, size: Option<(u16, u16)>) -> Option<Value> {
        let message = match size {
            Some((width, height)) => json!({"resize":{"width":width,"height":height}}),
            None => json!({"restore":{}}),
        };
        if self.requested.as_ref() == Some(&message) {
            return None;
        }
        self.requested = Some(message.clone());
        self.available.then_some(message)
    }

    pub fn receive(&mut self, message: &Value, updates: &Updates) -> Option<Value> {
        if message.get("ready").is_some() {
            self.available = true;
            updates.send_modify(|s| {
                s.resizable = true;
                s.resize_issue = None;
            });
            return self.requested.clone();
        }
        if let Some(reason) = message["unavailable"]["_0"].as_str() {
            self.available = false;
            updates.send_modify(|s| {
                s.resizable = false;
                s.resize_issue = Some(reason.into());
                s.metrics.desktop = None;
            });
        }
        if let Some(size) = message.get("resized") {
            let width = u16::try_from(size["width"].as_u64()?).ok()?;
            let height = u16::try_from(size["height"].as_u64()?).ok()?;
            if width > 0 && height > 0 {
                updates.send_modify(|s| s.metrics.desktop = Some((width, height)));
            }
        }
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::session::Snapshot;
    use tokio::sync::watch;

    #[test]
    fn only_the_last_resize_is_replayed_when_host_support_returns() {
        let (updates, _) = watch::channel(Snapshot::default());
        let mut display = Display::default();
        assert!(display.request(Some((800, 600))).is_none());
        assert!(display.request(Some((1200, 800))).is_none());
        let ready = json!({"ready":{}});
        assert_eq!(
            display.receive(&ready, &updates).unwrap(),
            json!({"resize":{"width":1200,"height":800}})
        );
        assert!(display.request(Some((1200, 800))).is_none());
        display.receive(&json!({"resized":{"width":1200,"height":800}}), &updates);
        assert_eq!(updates.borrow().metrics.desktop, Some((1200, 800)));
        display.receive(&json!({"unavailable":{"_0":"Unsupported"}}), &updates);
        assert!(!updates.borrow().resizable);
        assert_eq!(
            updates.borrow().resize_issue.as_deref(),
            Some("Unsupported")
        );
        assert!(updates.borrow().metrics.desktop.is_none());
        assert!(display.request(None).is_none());
        assert_eq!(
            display.receive(&ready, &updates).unwrap(),
            json!({"restore":{}})
        );
        assert!(updates.borrow().resizable);
        assert!(updates.borrow().resize_issue.is_none());
    }
}
