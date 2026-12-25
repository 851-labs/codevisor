use super::{Credits, Period};
use chrono::{DateTime, Local, TimeDelta, Utc};

pub(super) struct Reading {
    pub used: f64,
    pub pace: Option<Pace>,
    pub caption: Option<String>,
}

pub(super) struct Pace {
    pub expected: f64,
    pub reserve: f64,
    until_empty: Option<f64>,
}

impl Pace {
    fn new(minutes: f64, remaining: f64, used: f64) -> Option<Self> {
        let duration = minutes * 60.;
        if !duration.is_finite() || remaining <= 0. || remaining > duration {
            return None;
        }
        let elapsed = duration - remaining;
        let expected = elapsed / duration * 100.;
        if expected < 3. {
            return None;
        }
        Some(Self {
            expected,
            reserve: expected - used,
            until_empty: (used > expected).then(|| elapsed * (100. - used) / used),
        })
    }

    fn labels(&self, now: DateTime<Utc>) -> [String; 2] {
        let reserve = match self.reserve.round() as i32 {
            0 => "On pace".into(),
            n if n > 0 => format!("{n}% in reserve"),
            n => format!("{}% in deficit", -n),
        };
        let outlook = match self.until_empty {
            None => "Lasts until reset".into(),
            Some(0.) => "Runs out now".into(),
            Some(seconds) => {
                let until_empty = TimeDelta::milliseconds((seconds * 1000.).round() as i64);
                format!("Runs out {}", moment(now, now + until_empty))
            }
        };
        [reserve, outlook]
    }
}

fn moment(now: DateTime<Utc>, at: DateTime<Utc>) -> String {
    let seconds = at.signed_duration_since(now).as_seconds_f64();
    if seconds >= 86_400. {
        return at.with_timezone(&Local).format("%a %H:%M").to_string();
    }
    let (value, unit) = if seconds >= 3570. {
        (seconds / 3600., "hour")
    } else if seconds >= 59.5 {
        (seconds / 60., "minute")
    } else {
        (seconds, "second")
    };
    let n = value.round().max(1.) as u32;
    let suffix = if n == 1 { "" } else { "s" };
    format!("in {n} {unit}{suffix}")
}

impl Period {
    pub(super) fn reading(&self, now: DateTime<Utc>) -> Reading {
        let used = self.used_percent.clamp(0., 100.);
        let resets_at = self
            .resets_at
            .as_deref()
            .and_then(|at| DateTime::parse_from_rfc3339(at).ok())
            .map(|at| at.to_utc());
        let pace = self
            .duration_minutes
            .zip(resets_at)
            .and_then(|(minutes, at)| {
                Pace::new(
                    minutes,
                    at.signed_duration_since(now).as_seconds_f64(),
                    used,
                )
            });
        let caption = resets_at.map(|at| {
            let reset = if at <= now {
                "Resets soon".to_owned()
            } else {
                format!("Resets {}", moment(now, at))
            };
            pace.iter()
                .flat_map(|p| p.labels(now))
                .chain([reset])
                .map(|s| s.replace(' ', "\u{a0}"))
                .collect::<Vec<_>>()
                .join(" · ")
        });
        Reading {
            used,
            pace,
            caption,
        }
    }
}

impl Credits {
    pub(super) fn display(&self) -> String {
        if self.unlimited {
            return "Unlimited".into();
        }
        let Some(balance) = &self.balance else {
            return "Available".into();
        };
        let Some(amount) = balance.parse::<f64>().ok().filter(|n| n.is_finite()) else {
            return balance.clone();
        };
        let number = format!("{:.2}", amount.abs());
        let (whole, fraction) = number.split_once('.').unwrap_or((&number, ""));
        let mut text = String::new();
        if amount < 0. && number != "0.00" {
            text.push('-');
        }
        for (i, digit) in whole.chars().enumerate() {
            if i > 0 && (whole.len() - i).is_multiple_of(3) {
                text.push(',');
            }
            text.push(digit);
        }
        let fraction = fraction.trim_end_matches('0');
        if !fraction.is_empty() {
            text.push('.');
            text.push_str(fraction);
        }
        text
    }
}

#[cfg(test)]
mod tests;
