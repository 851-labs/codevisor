use super::progress::Progress;
use anyhow::{Result, ensure};
use desktop_core::profile_path::Kind;
use desktop_onboarding::Preparation;
use serde::{Deserialize, de::DeserializeOwned};
use std::{fs::File, io::Read, path::Path};
use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System};

const LIMIT: u64 = 16 * 1024;

#[derive(Clone, Deserialize, PartialEq, Eq)]
pub(super) struct Boot {
    pub(super) pid: u32,
    #[serde(rename = "bootId")]
    pub(super) id: String,
}

impl Boot {
    fn live(&self) -> Result<bool> {
        ensure!(
            (1..=i32::MAX as u32).contains(&self.pid)
                && !self.id.trim().is_empty()
                && self.id.len() <= 256
                && !self.id.contains(char::is_control)
        );
        let pid = Pid::from_u32(self.pid);
        let mut system = System::new();
        system.refresh_processes_specifics(
            ProcessesToUpdate::Some(&[pid]),
            ProcessRefreshKind::new(),
        );
        Ok(system.process(pid).is_some())
    }
}

#[derive(Deserialize)]
struct Port {
    #[serde(flatten)]
    boot: Boot,
    port: u16,
}

pub(super) enum Record {
    Missing,
    Progress(Boot, Preparation),
    Listening(Boot, u16),
}

pub(super) fn read(repo: &Path) -> Result<Record> {
    ensure!(Kind::at(repo)? == Kind::Directory);
    let mut data = repo.to_owned();
    for part in ["tmp", ".codevisor", "data"] {
        data.push(part);
        match Kind::at(&data)? {
            Kind::Directory => (),
            Kind::Missing => return Ok(Record::Missing),
            _ => anyhow::bail!("Invalid worktree directory"),
        }
    }
    records(&data, Boot::live)
}

pub(super) fn read_owned(data: &Path, boot: &Boot) -> Result<Record> {
    ensure!(Kind::at(data)? == Kind::Directory);
    records(data, |candidate| Ok(candidate == boot))
}

fn records(data: &Path, live: impl Fn(&Boot) -> Result<bool>) -> Result<Record> {
    let port = read_file::<Port>(&data.join("server-port.json"))?;
    let progress = read_file::<Progress>(&data.join("server-startup.json"))?;
    resolve(port, progress, live)
}

fn resolve(
    port: Option<Port>,
    progress: Option<Progress>,
    live: impl Fn(&Boot) -> Result<bool>,
) -> Result<Record> {
    if let Some(port) = port
        && live(&port.boot)?
    {
        ensure!(port.port != 0);
        if let Some(report) = &progress
            && report.boot != port.boot
            && live(&report.boot)?
        {
            anyhow::bail!("Conflicting server identities");
        }
        return Ok(Record::Listening(port.boot, port.port));
    }
    if let Some(report) = progress
        && live(&report.boot)?
        && let Some(phase) = report.phase()?
    {
        return Ok(Record::Progress(report.boot, phase));
    }
    Ok(Record::Missing)
}

pub(super) fn read_file<T: DeserializeOwned>(path: &Path) -> Result<Option<T>> {
    match Kind::at(path)? {
        Kind::File => (),
        Kind::Missing => return Ok(None),
        _ => anyhow::bail!("Invalid worktree record"),
    }
    let mut file = File::open(path)?;
    let meta = file.metadata()?;
    ensure!(Kind::of(&meta) == Kind::File && meta.len() <= LIMIT);
    let mut bytes = Vec::new();
    file.by_ref().take(LIMIT + 1).read_to_end(&mut bytes)?;
    ensure!(bytes.len() as u64 <= LIMIT && Kind::at(path)? == Kind::File);
    Ok(Some(serde_json::from_slice(&bytes)?))
}

#[cfg(test)]
mod tests;
