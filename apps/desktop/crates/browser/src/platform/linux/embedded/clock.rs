use anyhow::Result;
use desktop_ui::x11;
use gpui::{App, Global, Window, WindowId};
use std::{
    cell::Cell,
    collections::HashMap,
    rc::{Rc, Weak},
    time::{Duration, Instant},
};
use x11rb::{
    connection::Connection,
    protocol::{
        Event,
        xinput::{ConnectionExt, Device, EventMask, XIEventMask},
    },
    rust_connection::RustConnection,
};

#[derive(Default)]
struct Windows(HashMap<WindowId, Weak<Clock>>);

impl Global for Windows {}

pub(super) struct Clock {
    events: Option<RustConnection>,
    last: Cell<Option<(u32, Instant)>>,
}

impl Clock {
    pub(super) fn for_frame(window: &Window, cx: &mut App) -> Rc<Self> {
        let id = window.window_handle().window_id();
        let windows = &mut cx.default_global::<Windows>().0;
        if let Some(clock) = windows.get(&id).and_then(Weak::upgrade) {
            return clock;
        }
        windows.retain(|_, entry| entry.strong_count() > 0);
        let clock = Rc::new(Self {
            events: subscribe(window).ok(),
            last: Cell::default(),
        });
        windows.insert(id, Rc::downgrade(&clock));
        clock
    }

    pub(super) fn host(&self) -> Option<u32> {
        let events = self.events.as_ref()?;
        loop {
            match events.poll_for_event() {
                Ok(Some(Event::XinputButtonPress(event))) if matches!(event.detail, 1..=3) => {
                    self.last.set(Some((event.time, Instant::now())));
                }
                Ok(Some(_)) => {}
                Ok(None) => {
                    return self
                        .last
                        .get()
                        .filter(|(_, received)| received.elapsed() < Duration::from_secs(60))
                        .map(|(time, _)| time);
                }
                Err(_) => return None,
            }
        }
    }

    pub(super) fn current(&self, page: u32) -> bool {
        self.host().is_none_or(|host| follows(page, host))
    }
}

fn subscribe(window: &Window) -> Result<RustConnection> {
    let host = u32::try_from(x11::window_id(window)?)?;
    let (events, _) = x11rb::connect(None)?;
    events.xinput_xi_query_version(2, 0)?.reply()?;
    events
        .xinput_xi_select_events(
            host,
            &[EventMask {
                deviceid: Device::ALL_MASTER.into(),
                mask: vec![XIEventMask::BUTTON_PRESS],
            }],
        )?
        .check()?;
    Ok(events)
}

fn follows(page: u32, host: u32) -> bool {
    page == 0 || (page.wrapping_sub(host) as i32) > 0
}

#[cfg(test)]
mod tests {
    use super::follows;

    #[test]
    fn delayed_gtk_dispatch_cannot_reverse_a_newer_host_press() {
        assert!(!follows(817, 820));
        assert!(!follows(820, 820));
        assert!(follows(821, 820));
    }

    #[test]
    fn server_time_wraps_and_missing_timestamps_still_allow_activation() {
        assert!(!follows(u32::MAX - 2, 3));
        assert!(follows(3, u32::MAX - 2));
        assert!(follows(0, 820));
    }
}
