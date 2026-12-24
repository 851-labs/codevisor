use super::{
    ATTACHMENTS, DATABASE, Database,
    attachments::Attachments,
    paths::{Kind, canonical_id, move_to_backup, profile_directory, read_database, sync_directory},
};
use anyhow::{Context, Result, ensure};
use std::{
    fs,
    path::{Path, PathBuf},
};
use uuid::Uuid;

pub(super) fn load(profile: &Path) -> Result<Database> {
    let backups = Backups::read(profile)?;
    let directory = profile.join(ATTACHMENTS);
    let database = profile.join(DATABASE);
    let corrupt = match Index::read(&database)? {
        Index::Available(data) => {
            let unreferenced = Attachments::unreferenced(directory, &data)?;
            if backups.pending.is_some() {
                backups.recover(profile, None, unreferenced)?;
            } else {
                unreferenced.remove_orphans();
            }
            return Ok(data);
        }
        Index::Corrupt => Some(database.as_path()),
        Index::Missing => None,
    };
    let attachments = Attachments::read(directory)?;
    if corrupt.is_some() || backups.pending.is_some() || !attachments.is_empty() {
        backups.recover(profile, corrupt, attachments)?;
    }
    Ok(Database::new())
}

pub(super) fn stage_reset(profile: &Path) -> Result<()> {
    let profile = profile_directory(profile)?;
    let backup = profile.join(format!("drafts.{}.attachments", Uuid::new_v4()));
    Attachments::read(profile.join(ATTACHMENTS))?.preserve(&backup)
}

pub fn clear_backups(profile: &Path) -> Result<()> {
    let profile = profile_directory(profile)?;
    let backups = Backups::read(&profile)?;
    ensure!(backups.pending.is_none(), "Draft recovery is still pending");
    for directory in backups.attachments {
        Attachments::read(directory)?.clear()?;
    }
    for file in backups.unreadable {
        fs::remove_file(file)?;
    }
    Ok(())
}

enum Index {
    Available(Database),
    Corrupt,
    Missing,
}

impl Index {
    fn read(path: &Path) -> Result<Self> {
        match Kind::at(path)? {
            Kind::Missing => return Ok(Self::Missing),
            Kind::File => (),
            _ => anyhow::bail!("Unexpected composer drafts file"),
        }
        let bytes = read_database(path).context("Could not read composer drafts")?;
        Ok(match serde_json::from_slice(&bytes) {
            Ok(data) => Self::Available(data),
            Err(_) => Self::Corrupt,
        })
    }
}

#[derive(Default)]
struct Backups {
    pending: Option<PathBuf>,
    unreadable: Vec<PathBuf>,
    attachments: Vec<PathBuf>,
}

impl Backups {
    fn read(profile: &Path) -> Result<Self> {
        let mut backups = Self::default();
        for entry in fs::read_dir(profile)? {
            let entry = entry?;
            let name = entry.file_name();
            let Some(extension) = name.to_str().and_then(backup_extension) else {
                continue;
            };
            let path = entry.path();
            match extension {
                "recovering" => {
                    ensure!(
                        backups.pending.is_none()
                            && Kind::at(&path)? == Kind::File
                            && entry.metadata()?.len() == 0,
                        "Unexpected draft recovery record"
                    );
                    backups.pending = Some(path);
                }
                "attachments" if Kind::at(&path)? == Kind::Directory => {
                    backups.attachments.push(path)
                }
                "unreadable" if Kind::at(&path)? == Kind::File => backups.unreadable.push(path),
                _ => (),
            }
        }
        Ok(backups)
    }

    fn recover(
        self,
        profile: &Path,
        corrupt: Option<&Path>,
        attachments: Attachments,
    ) -> Result<()> {
        let marker = self.recovery_marker(profile, corrupt)?;
        sync_directory(profile)?;

        let backup = marker.with_extension("unreadable");
        match Kind::at(&backup)? {
            Kind::Missing => (),
            Kind::File if corrupt.is_none() => (),
            _ => anyhow::bail!("Draft backup already exists"),
        }
        attachments
            .preserve(&marker.with_extension("attachments"))
            .context("Could not preserve unreadable draft attachments")?;
        if let Some(database) = corrupt {
            move_to_backup(database, Kind::File, &backup)
                .context("Could not preserve unreadable drafts")?;
            eprintln!("The unreadable drafts file was retained in the desktop profile.");
        }

        sync_directory(profile)?;
        fs::remove_file(marker)?;
        sync_directory(profile)
    }

    fn recovery_marker(self, profile: &Path, corrupt: Option<&Path>) -> Result<PathBuf> {
        if let Some(marker) = self.pending {
            return Ok(marker);
        }
        let marker = match (corrupt, self.unreadable.as_slice()) {
            (None, [legacy]) => legacy.with_extension("recovering"),
            _ => profile.join(format!("drafts.{}.recovering", Uuid::new_v4())),
        };
        fs::File::create_new(&marker)?.sync_all()?;
        Ok(marker)
    }
}

fn backup_extension(name: &str) -> Option<&str> {
    let (id, extension) = name.strip_prefix("drafts.")?.split_once('.')?;
    canonical_id(id)?;
    Some(extension)
}
