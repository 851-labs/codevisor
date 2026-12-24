use super::Status;
use serde::Deserialize;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Migration {
    pub id: String,
    pub name: String,
    pub completed: u64,
    pub total: u64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Health {
    pub(super) boot_id: String,
    pub(super) process_id: u32,
    pub(super) version: String,
    pub(super) git: Option<String>,
    ok: bool,
    database: Database,
    migration: Option<Report>,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Database {
    Ready,
    Migrating,
    Failed,
}

impl Health {
    pub(super) fn pending(&self) -> Option<Status> {
        match self.database {
            Database::Failed => Some(Status::Failed(self.upgrade_failure())),
            Database::Migrating => Some(Status::Migrating(Migration::from_report(
                self.migration.as_ref(),
            ))),
            Database::Ready if !self.ok => Some(Status::Waiting(
                "The database is ready. Waiting for Codevisor Server to finish starting.".into(),
            )),
            Database::Ready => None,
        }
    }

    fn upgrade_failure(&self) -> String {
        let report = self.migration.as_ref();
        let step = report
            .and_then(|m| label(&m.name))
            .unwrap_or("Updating server data");
        let reason = report.and_then(|m| m.error.as_deref()).unwrap_or_default();
        format!("{step} failed. {}", recovery(reason))
    }
}

#[derive(Default, Deserialize)]
#[serde(default)]
struct Report {
    id: String,
    name: String,
    completed: i64,
    total: i64,
    error: Option<String>,
}

impl Migration {
    fn from_report(report: Option<&Report>) -> Self {
        let total = report.map_or(0, |m| m.total.max(0));
        let completed = report.map_or(0, |m| m.completed.clamp(0, total));
        Self {
            id: report
                .and_then(|m| label(&m.id))
                .unwrap_or("data-upgrade")
                .into(),
            name: report
                .and_then(|m| label(&m.name))
                .unwrap_or("Updating server data")
                .into(),
            completed: completed as u64,
            total: total as u64,
        }
    }
}

fn label(text: &str) -> Option<&str> {
    let text = text.trim();
    let valid = !text.is_empty()
        && text.len() <= 128
        && text
            .chars()
            .all(|c| c.is_alphanumeric() || " ._()-".contains(c));
    valid.then_some(text)
}

fn recovery(error: &str) -> &'static str {
    let error = error.to_ascii_lowercase();
    let mentions = |terms: &[&str]| terms.iter().any(|term| error.contains(*term));
    if mentions(&[
        "disk full",
        "disk is full",
        "sqlite_full",
        "enospc",
        "no space left",
    ]) {
        return "The disk is full. Free up space on the server and retry.";
    }
    if mentions(&["database is locked", "sqlite_busy", "sqlite_locked"]) {
        return "The database is locked. Check whether another server is using it and retry.";
    }
    if mentions(&[
        "permission denied",
        "eacces",
        "sqlite_readonly",
        "readonly database",
    ]) {
        return "Check that the server can write to its data folder and retry.";
    }
    if error.contains("already exists with different contents") {
        return "Two files conflict. Check the development server log for the files and back them up before retrying.";
    }
    if mentions(&[
        "canonical chat verification failed",
        "transcript migration verification failed",
    ]) {
        return "The server couldn’t verify the updated chat history. Check the development server log before retrying.";
    }
    if mentions(&[
        "attachment failed verification",
        "attachment object failed verification",
        "attachment repair failed",
        "attachment checksum mismatch",
    ]) {
        return "An attachment couldn’t be verified. Check the development server log before retrying.";
    }
    "Check the development server log for the data update error and retry."
}
