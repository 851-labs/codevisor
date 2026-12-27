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
        let text = desktop_transcript::worked_duration(millis / 1_000);
        let due = self
            .now
            .saturating_add(desktop_transcript::next_working_tick(millis) as i64);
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
    fn elapsed_shows_the_two_most_significant_units() {
        for (now, expected) in [
            (-700, "0s"),
            (59_999, "59s"),
            (60_000, "1m 0s"),
            (3_599_999, "59m 59s"),
            (3_600_000, "1h 0m"),
            (3_940_000, "1h 5m"),
            (86_399_999, "23h 59m"),
            (86_400_000, "1d 0h"),
            (187_200_000, "2d 4h"),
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
        assert_eq!(clock.next, Some(3_663_000));
        clock.label(Status::Working(Some(3_660_500)));
        assert_eq!(clock.next, Some(3_662_500));
        clock.label(Status::Working(Some(0)));
        assert_eq!(clock.next, Some(3_662_500));
    }
}
