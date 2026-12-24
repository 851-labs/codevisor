use super::*;
use std::path::PathBuf;

pub(super) struct Sounds {
    system: Vec<String>,
}

pub(super) struct Choices {
    pub system: Vec<String>,
    pub custom: Vec<String>,
}

pub(crate) fn default_sound() -> &'static str {
    if cfg!(target_os = "macos") {
        "/System/Library/Sounds/Glass.aiff"
    } else if cfg!(windows) {
        r"C:\Windows\Media\Windows Notify System Generic.wav"
    } else {
        "/usr/share/sounds/freedesktop/stereo/complete.oga"
    }
}

pub(crate) async fn load() -> Result<Box<dyn Screen>> {
    let mut system = Vec::new();
    for directory in directories() {
        let Ok(mut files) = tokio::fs::read_dir(directory).await else {
            continue;
        };
        while let Ok(Some(file)) = files.next_entry().await {
            let path = file.path();
            if catalog_entry(&path)
                && file.metadata().await.is_ok_and(|meta| meta.is_file())
                && let Some(path) = path.to_str()
            {
                system.push(path.to_owned());
            }
        }
    }
    Ok(Box::new(Sounds { system }))
}

fn directories() -> Vec<PathBuf> {
    let default = Path::new(default_sound()).parent().unwrap().to_owned();
    #[cfg(target_os = "macos")]
    {
        let mut directories = vec![default, PathBuf::from("/Library/Sounds")];
        if let Some(home) = std::env::home_dir() {
            directories.push(home.join("Library/Sounds"));
        }
        directories
    }
    #[cfg(not(target_os = "macos"))]
    vec![default]
}

fn catalog_entry(path: &Path) -> bool {
    let Some(name) = path.file_name().and_then(|file| file.to_str()) else {
        return false;
    };
    if name.starts_with('.') || name.starts_with("Codevisor-") {
        return false;
    }
    let extension = path
        .extension()
        .unwrap_or_default()
        .to_string_lossy()
        .to_ascii_lowercase();
    if cfg!(windows) {
        return extension == "wav";
    }
    matches!(extension.as_str(), "wav" | "aif" | "aiff" | "caf")
        || cfg!(target_os = "linux") && matches!(extension.as_str(), "oga" | "ogg" | "flac" | "au")
}

impl Sounds {
    pub(super) fn choices(&self, p: &SettingsPreferences) -> Choices {
        let custom = custom_paths(p);
        let mut system = self.system.clone();
        for selected in [
            default_sound(),
            &p.chat_finished_sound_path,
            &p.action_required_sound_path,
        ] {
            if !selected.is_empty() {
                system.push(selected.to_owned());
            }
        }
        system.retain(|path| !custom.contains(path));
        sort_paths(&mut system);
        Choices { system, custom }
    }
}

fn custom_paths(p: &SettingsPreferences) -> Vec<String> {
    let mut custom = p.custom_sounds.clone();
    sort_paths(&mut custom);
    custom
}

fn sort_paths(paths: &mut Vec<String>) {
    paths.sort_by_cached_key(|path| (store::name(Path::new(path)).to_lowercase(), path.clone()));
    paths.dedup();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preserves_both_saved_choices_without_listing_custom_copies_as_system_sounds() {
        let p = SettingsPreferences {
            chat_finished_sound_path: "Legacy.wav".into(),
            action_required_sound_path: "Chime.wav".into(),
            custom_sounds: vec!["Z.wav".into(), "Chime.wav".into(), "Chime.wav".into()],
            ..Default::default()
        };
        let sounds = Sounds {
            system: vec!["Chime.wav".into(), "Ping.wav".into()],
        };
        let choices = sounds.choices(&p);
        assert!(choices.system.iter().any(|s| s == "Legacy.wav"));
        assert!(choices.system.iter().any(|s| s == default_sound()));
        assert!(!choices.system.iter().any(|s| s == "Chime.wav"));
        assert_eq!(choices.custom, ["Chime.wav", "Z.wav"]);
    }

    #[test]
    fn hides_prepared_copies_and_hidden_files_from_the_system_catalog() {
        assert!(catalog_entry(Path::new("Note.WAV")));
        for path in [
            "Codevisor-Rust-Chime.wav",
            "Codevisor-Chime.wav",
            ".hidden.wav",
            "data.txt",
        ] {
            assert!(!catalog_entry(Path::new(path)));
        }
    }
}
