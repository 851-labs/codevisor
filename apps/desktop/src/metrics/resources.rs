use super::DebugMetrics;
use gpui::{AppContext, Context, Task};
use std::time::Duration;
use sysinfo::{MemoryRefreshKind, Pid, ProcessRefreshKind, ProcessesToUpdate, System};

#[cfg(target_os = "linux")]
mod linux;

const INTERVAL: Duration = Duration::from_millis(500);

#[derive(Default)]
pub(super) struct Resources {
    cpu_percent: Option<f32>,
    resident: Option<u64>,
    physical: u64,
}

impl Resources {
    pub fn cpu_label(&self) -> String {
        self.cpu_percent
            .map_or_else(|| "—".into(), |value| format!("{value:.1}%"))
    }

    pub fn cpu_fraction(&self) -> f32 {
        self.cpu_percent.unwrap_or_default() / 100.
    }

    pub fn memory_label(&self) -> String {
        self.resident.map_or_else(|| "—".into(), memory_size)
    }

    pub fn memory_fraction(&self) -> f32 {
        if self.physical == 0 {
            return 0.;
        }
        self.resident.unwrap_or_default() as f32 / self.physical as f32
    }
}

pub(super) fn sample(cx: &Context<DebugMetrics>) -> Task<()> {
    cx.spawn(async move |weak, cx| {
        let mut sampler = cx.background_spawn(async { Sampler::new() }).await;
        loop {
            let (next, reading) = cx
                .background_spawn(async move {
                    let reading = sampler.read();
                    (sampler, reading)
                })
                .await;
            sampler = next;
            let updated = weak.update(cx, |view, cx| {
                view.resources = reading;
                cx.notify();
            });
            if updated.is_err() {
                return;
            }
            cx.background_executor().timer(INTERVAL).await;
        }
    })
}

struct Sampler {
    system: System,
    pid: Pid,
    #[cfg(target_os = "linux")]
    cpu: linux::Cpu,
}

impl Sampler {
    fn new() -> Self {
        let pid = Pid::from_u32(std::process::id());
        let mut system = System::new();
        system.refresh_memory_specifics(MemoryRefreshKind::new().with_ram());
        #[cfg(target_os = "macos")]
        system.refresh_processes_specifics(
            ProcessesToUpdate::Some(&[pid]),
            ProcessRefreshKind::new(),
        );
        Self {
            system,
            pid,
            #[cfg(target_os = "linux")]
            cpu: linux::Cpu::new(),
        }
    }

    fn read(&mut self) -> Resources {
        let kind = ProcessRefreshKind::new().with_memory();
        #[cfg(not(target_os = "linux"))]
        let kind = kind.with_cpu();
        #[cfg(target_os = "windows")]
        let primed = self.system.process(self.pid).is_some();
        let refreshed = self
            .system
            .refresh_processes_specifics(ProcessesToUpdate::Some(&[self.pid]), kind);
        let process = self.system.process(self.pid).filter(|_| refreshed > 0);
        #[cfg(target_os = "linux")]
        let cpu_percent = self.cpu.sample();
        #[cfg(not(target_os = "linux"))]
        let cpu_percent = process.map(|process| process.cpu_usage());
        #[cfg(target_os = "windows")]
        let cpu_percent = cpu_percent.filter(|_| primed);
        Resources {
            cpu_percent: cpu_percent.filter(|value| value.is_finite() && *value >= 0.),
            resident: process.map(|process| process.memory()),
            physical: self.system.total_memory(),
        }
    }
}

fn memory_size(bytes: u64) -> String {
    let (unit, divisor, scale) = match bytes {
        1 => return "1 byte".into(),
        0..1024 => return format!("{bytes} bytes"),
        _ if bytes < 1 << 20 => ("KB", 1_u64 << 10, 1.),
        _ if bytes < 1 << 30 => ("MB", 1_u64 << 20, 10.),
        _ if bytes < 1 << 40 => ("GB", 1_u64 << 30, 100.),
        _ => ("TB", 1_u64 << 40, 100.),
    };
    let rounded = (bytes as f64 / divisor as f64 * scale).round() / scale;
    format!("{rounded} {unit}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reports_multicore_usage_and_resident_share_of_physical_ram() {
        let reading = Resources {
            cpu_percent: Some(185.27),
            resident: Some(1536 << 20),
            physical: 12 << 30,
        };
        assert_eq!(reading.cpu_label(), "185.3%");
        assert_eq!(reading.memory_label(), "1.5 GB");
        assert_eq!(reading.memory_fraction(), 0.125);
        assert_eq!(memory_size(768 << 20), "768 MB");
        assert_eq!(Resources::default().memory_fraction(), 0.);
    }
}
