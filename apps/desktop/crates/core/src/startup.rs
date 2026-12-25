use anyhow::{Result, ensure};
use chrono::{DateTime, FixedOffset, TimeDelta, Utc};
use serde::Deserialize;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartupProgress {
    version: u32,
    stage: Stage,
    state: State,
    started_at: DateTime<FixedOffset>,
    updated_at: DateTime<FixedOffset>,
    completed: u64,
    total: u64,
    work: Option<Work>,
}

#[derive(Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
enum Stage {
    LoadingRuntime,
    AcquiringDatabase,
    OpeningDatabase,
    RestoringTerminals,
    InitializingServices,
    CheckingHealth,
    Ready,
}

#[derive(Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
enum State {
    Starting,
    Ready,
    Failed,
}

#[derive(Deserialize)]
struct Work {
    completed: u64,
    total: u64,
}

pub struct StartupStep {
    pub label: &'static str,
    pub completed: u64,
    pub total: u64,
    pub work: Option<(u64, u64)>,
    pub failed: bool,
}

impl StartupProgress {
    pub fn current(&self) -> Result<Option<StartupStep>> {
        self.step(Utc::now())
    }

    fn step(&self, now: DateTime<Utc>) -> Result<Option<StartupStep>> {
        let (expected, label) = match self.stage {
            Stage::LoadingRuntime => (2, "Loading server runtime"),
            Stage::AcquiringDatabase => (3, "Waiting for database access"),
            Stage::OpeningDatabase => (3, "Preparing database"),
            Stage::RestoringTerminals => (4, "Restoring saved terminals"),
            Stage::InitializingServices => (5, "Initializing server services"),
            Stage::CheckingHealth | Stage::Ready => (6, "Checking server connection"),
        };
        ensure!(self.version == 1 && self.total == 7 && self.completed == expected);
        ensure!(
            self.started_at <= self.updated_at && self.updated_at <= now + TimeDelta::seconds(5)
        );
        ensure!(self.state != State::Ready || self.stage == Stage::Ready);
        if now.signed_duration_since(self.started_at) > TimeDelta::minutes(10) {
            return Ok(None);
        }
        let mut work = None;
        if let Some(progress) = &self.work {
            ensure!(progress.completed <= progress.total);
            if progress.total > 0 {
                work = Some((progress.completed, progress.total));
            }
        }
        Ok(Some(StartupStep {
            label,
            completed: self.completed,
            total: self.total,
            work,
            failed: self.state == State::Failed,
        }))
    }
}

#[cfg(test)]
mod tests;
