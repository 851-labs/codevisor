use serde::Deserialize;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Progress {
    stage: String,
    pub percent: Option<f32>,
    completed: Option<u64>,
    total: Option<u64>,
    bytes: Option<f64>,
    bytes_per_second: Option<f64>,
}

impl Progress {
    pub fn label(&self) -> String {
        let label = match self.stage.as_str() {
            "connecting" => "Connecting…",
            "counting" => "Counting objects…",
            "receiving" => "Receiving objects…",
            "resolving" => "Resolving deltas…",
            "checkout" => "Checking out files…",
            "copying" => "Copying env files…",
            _ => "Cloning…",
        };
        match self.percent {
            Some(p) => format!("{label} {p:.0}%"),
            None => label.into(),
        }
    }

    pub fn detail(&self) -> Option<String> {
        if let Some(bytes) = self.bytes {
            let size = byte_count(bytes);
            return Some(match self.bytes_per_second {
                Some(rate) => format!("{size} · {}/s", byte_count(rate)),
                None => size,
            });
        }

        let counts = format!("{} of {}", self.completed?, self.total?);
        Some(if self.stage == "receiving" {
            format!("{counts} objects")
        } else {
            counts
        })
    }
}

pub(super) fn byte_count(mut size: f64) -> String {
    for unit in ["B", "KB", "MB", "GB", "TB"] {
        if size < 1000. || unit == "TB" {
            return if size.fract() == 0. {
                format!("{size:.0} {unit}")
            } else {
                format!("{size:.1} {unit}")
            };
        }
        size /= 1000.;
    }
    unreachable!()
}
