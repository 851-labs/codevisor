use super::Sample;
use anyhow::{Result, ensure};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use desktop_core::Client;
use serde::Deserialize;
use serde_json::json;
use std::{process::Stdio, time::Duration};
use tokio::process::Command;

const MAX_SAMPLE_BYTES: usize = 1024 * 1024;
const HEADER: usize = 44;
const PLAYBACK_TIMEOUT: Duration = Duration::from_secs(30);

#[derive(Deserialize)]
struct Preview {
    voice: String,
    audio: String,
}

pub(super) async fn fetch(client: Client, voice: String) -> Result<Sample> {
    ensure!(!client.is_remote(), "Local Voice client unavailable");
    let response: Preview = client
        .post("/v1/voice/previews", &json!({"voice":voice}))
        .await?;
    response.decode(&voice)
}

impl Preview {
    fn decode(self, voice: &str) -> Result<Sample> {
        ensure!(self.voice == voice, "Unexpected voice");
        ensure!(
            self.audio.len() <= MAX_SAMPLE_BYTES.div_ceil(3) * 4,
            "Oversized preview"
        );
        let wav = STANDARD.decode(self.audio)?;
        ensure!(valid_wave(&wav), "Invalid voice sample");
        Ok(wav.into())
    }
}

fn valid_wave(wav: &[u8]) -> bool {
    if wav.len() <= HEADER || wav.len() > MAX_SAMPLE_BYTES || !wav.len().is_multiple_of(2) {
        return false;
    }
    let length = wav.len() as u32;
    &wav[..4] == b"RIFF"
        && wav[4..8] == (length - 8).to_le_bytes()
        && &wav[8..16] == b"WAVEfmt "
        && wav[16..20] == 16u32.to_le_bytes()
        && wav[20..22] == 1u16.to_le_bytes()
        && wav[22..24] == 1u16.to_le_bytes()
        && wav[24..28] == 24_000u32.to_le_bytes()
        && wav[28..32] == 48_000u32.to_le_bytes()
        && wav[32..34] == 2u16.to_le_bytes()
        && wav[34..36] == 16u16.to_le_bytes()
        && &wav[36..40] == b"data"
        && wav[40..44] == (length - HEADER as u32).to_le_bytes()
}

pub(super) fn failure(error: &anyhow::Error) -> String {
    match error
        .downcast_ref::<desktop_core::ServerError>()
        .map(|e| e.status.as_u16())
    {
        Some(409) => "Save an OpenAI API key to hear this voice.".into(),
        Some(502) => "No voice sample was returned. Try again.".into(),
        Some(_) => crate::action::failure(error, "load the voice sample"),
        None => "Couldn’t load a playable voice sample. Try again.".into(),
    }
}

pub(super) async fn play(sample: Sample) -> Result<()> {
    tokio::time::timeout(PLAYBACK_TIMEOUT, play_sample(sample)).await?
}

fn player(path: &std::path::Path) -> Command {
    let mut command = Command::new(path);
    command
        .kill_on_drop(true)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    command
}

#[cfg(not(windows))]
async fn play_sample(sample: Sample) -> Result<()> {
    use std::io::Write;

    let file = tokio::task::spawn_blocking(move || -> Result<_> {
        let mut file = tempfile::Builder::new().suffix(".wav").tempfile()?;
        file.write_all(&sample)?;
        Ok(file.into_temp_path())
    })
    .await??;
    ensure!(file.is_absolute(), "Invalid sample path");
    #[cfg(target_os = "macos")]
    let players = ["/usr/bin/afplay"];
    #[cfg(not(target_os = "macos"))]
    let players = ["/usr/bin/pw-play", "/usr/bin/paplay", "/usr/bin/aplay"];
    for path in players {
        match player(path.as_ref()).arg(&file).status().await {
            Ok(status) if status.success() => return Ok(()),
            _ => continue,
        }
    }
    anyhow::bail!("No available audio player")
}

#[cfg(windows)]
async fn play_sample(sample: Sample) -> Result<()> {
    use anyhow::Context as _;
    use tokio::io::AsyncWriteExt;

    const CREATE_NO_WINDOW: u32 = 0x08000000;
    let root = std::env::var_os("SystemRoot").context("Missing system directory")?;
    let path =
        std::path::PathBuf::from(root).join(r"System32\WindowsPowerShell\v1.0\powershell.exe");
    ensure!(path.is_absolute(), "Invalid system directory");
    let mut child = player(&path)
        .creation_flags(CREATE_NO_WINDOW)
        .stdin(Stdio::piped())
        .args(["-NoProfile", "-NonInteractive", "-Command",
            "$ErrorActionPreference='Stop'; $wav=[IO.MemoryStream]::new(); [Console]::OpenStandardInput().CopyTo($wav); $wav.Position=0; [System.Media.SoundPlayer]::new($wav).PlaySync()"])
        .spawn()?;
    let mut input = child.stdin.take().context("Missing sample stream")?;
    input.write_all(&sample).await?;
    drop(input);
    ensure!(child.wait().await?.success(), "Could not play sound");
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_another_voice_before_decoding_and_never_accepts_non_audio_data() {
        let response = |audio: &str| Preview {
            voice: "one".into(),
            audio: audio.into(),
        };
        assert_eq!(
            response("!").decode("two").unwrap_err().to_string(),
            "Unexpected voice"
        );
        assert!(response("!").decode("one").is_err());
        assert!(
            response(&base64::Engine::encode(&STANDARD, "not audio"))
                .decode("one")
                .is_err()
        );
    }
}
