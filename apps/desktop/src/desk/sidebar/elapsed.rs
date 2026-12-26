use super::activity::Status;
use gpui::{App, Task, Window};
use std::{borrow::Cow, time::Duration};

pub(super) struct Clock {
    now: i64,
    next: Option<i64>,
}

#[derive(Default)]
struct Alarm {
    due: Option<i64>,
    task: Option<Task<()>>,
}

impl Clock {
    pub fn now() -> Self {
        Self {
            now: std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_millis() as i64,
            next: None,
        }
    }

    pub fn label(&mut self, status: Status) -> Cow<'static, str> {
        let Status::Working(Some(start)) = status else {
            return Cow::Borrowed(status.title());
        };
        let millis = self.now.saturating_sub(start).max(0);
        let seconds = millis / 1_000;
        let minutes = seconds / 60;
        let (text, delay) = if seconds < 60 {
            (format!("{seconds}s"), 1_000)
        } else {
            let time = if minutes < 60 {
                format!("{minutes}m")
            } else {
                format!("{}h {}m", minutes / 60, minutes % 60)
            };
            (time, 60_000 - millis % 60_000)
        };
        let due = self.now.saturating_add(delay);
        self.next = Some(self.next.map_or(due, |next| next.min(due)));
        Cow::Owned(format!("{} {text}", status.title()))
    }

    pub fn watch(self, window: &mut Window, cx: &mut App) {
        let Some(due) = self.next else { return };
        let alarm = window.use_state(cx, |_, _| Alarm::default());
        if alarm
            .read(cx)
            .due
            .is_some_and(|current| current <= due && current > self.now)
        {
            return;
        }
        alarm.update(cx, |alarm, cx| {
            alarm.due = Some(due);
            let delay = Duration::from_millis(due.saturating_sub(self.now).max(1) as u64);
            alarm.task = Some(cx.spawn(async move |weak, cx| {
                cx.background_executor().timer(delay).await;
                let _ = weak.update(cx, |alarm, cx| {
                    alarm.due = None;
                    cx.notify();
                });
            }));
        });
    }
}

#[cfg(test)]
mod tests {
    use super::{Clock, Status};

    fn clock(ms: i64) -> Clock {
        Clock {
            now: ms,
            next: None,
        }
    }

    #[test]
    fn elapsed_uses_the_sidebar_transition_time_and_matches_swift_boundaries() {
        for (now, expected) in [
            (-700, "0s"),
            (59_999, "59s"),
            (60_000, "1m"),
            (3_599_999, "59m"),
            (3_600_000, "1h 0m"),
            (3_940_000, "1h 5m"),
        ] {
            let mut clock = clock(now);
            let since = 0;
            assert_eq!(
                clock.label(Status::Working(Some(since))),
                format!("Working {expected}")
            );
        }
    }

    #[test]
    fn only_elapsed_rows_wake_the_shared_clock_and_the_earliest_change_wins() {
        let mut clock = clock(3_662_300);
        for status in [
            Status::Working(None),
            Status::SettingUp,
            Status::Waiting,
            Status::Input,
        ] {
            assert_eq!(clock.label(status), status.title());
            assert_eq!(clock.next, None);
        }
        clock.label(Status::Working(Some(0)));
        assert_eq!(clock.next, Some(3_720_000));
        clock.label(Status::Working(Some(3_660_000)));
        assert_eq!(clock.next, Some(3_663_300));
        clock.label(Status::Working(Some(0)));
        assert_eq!(clock.next, Some(3_663_300));
    }
}
