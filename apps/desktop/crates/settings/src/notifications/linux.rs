use super::{store, wave};
use anyhow::{Context as _, Result, ensure};
use std::{
    io::{Seek, Write},
    path::PathBuf,
    process::Stdio,
    time::Duration,
};
use tokio::{process::Command, time::timeout};

const RATE: u32 = 48_000;
const UNAVAILABLE: &str = "Choose a PCM WAV file. Other formats require FFmpeg on this device.";
const FAILED: &str = "Couldn’t convert this sound. Try a PCM WAV file.";

pub(super) async fn convert(extension: &str, source: PathBuf) -> Result<Vec<u8>> {
    let format = match extension {
        "ogg" | "oga" => "ogg",
        "aif" | "aiff" | "aifc" => "aiff",
        "flac" => "flac",
        "caf" => "caf",
        "au" => "au",
        "mp3" => "mp3",
        "aac" => "aac",
        _ => anyhow::bail!("Choose a supported audio file, such as WAV, Ogg, FLAC or MP3."),
    };
    let (input, temp) = tokio::task::spawn_blocking(move || {
        let mut input = tempfile::tempfile()?;
        input.write_all(&store::read_source(&source)?)?;
        input.rewind()?;
        Ok::<_, anyhow::Error>((input, store::conversion_directory()?))
    })
    .await??;
    let output = temp.path().join("sound.wav");
    let limit = RATE * wave::MAX_SECONDS + 1;
    let mut decoder = Command::new("/usr/bin/ffmpeg");
    decoder
        .env_clear()
        .stdin(Stdio::from(input))
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .args(["-nostdin", "-xerror", "-n", "-protocol_whitelist", "pipe"])
        .args(["-threads", "1", "-f", format, "-i", "pipe:0"])
        .args([
            "-map",
            "0:a:0",
            "-map_metadata",
            "-1",
            "-map_chapters",
            "-1",
        ])
        .arg("-af")
        .arg(format!("aresample={RATE},atrim=end_sample={limit}"))
        .args(["-ac", "2", "-c:a", "pcm_s16le", "-f", "wav"])
        .arg(&output);
    let status = timeout(Duration::from_secs(15), decoder.status())
        .await
        .context(FAILED)?
        .context(UNAVAILABLE)?;
    ensure!(status.success(), FAILED);
    tokio::task::spawn_blocking(move || {
        let _temp = temp;
        store::read_bounded(&output)
    })
    .await?
}
