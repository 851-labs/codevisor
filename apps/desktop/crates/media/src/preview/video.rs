use anyhow::{Result, ensure};
use std::io::{Read, Seek, SeekFrom};

#[cfg(any(target_os = "macos", test))]
pub(super) mod position;

#[cfg(any(target_os = "macos", test))]
#[repr(C)]
#[derive(Clone, Copy, Default, Debug, PartialEq, Eq)]
pub struct Time {
    pub(super) value: i64,
    pub(super) scale: i32,
}

#[cfg(any(target_os = "macos", test))]
impl Time {
    pub(super) fn bounded(self, duration: Self) -> Option<Self> {
        if self.scale <= 0 {
            return None;
        }
        let current = Self {
            value: self.value.max(0),
            ..self
        };
        if duration.scale <= 0 || duration.value <= 0 {
            return Some(current);
        }
        let scale = duration.scale.max(600_000);
        let last =
            (i128::from(duration.value) * i128::from(scale) - 1) / i128::from(duration.scale);
        if i128::from(current.value) * i128::from(scale) <= last * i128::from(current.scale) {
            return Some(current);
        }
        Some(Self {
            value: last.try_into().ok()?,
            scale,
        })
    }

    pub(super) fn context(self) -> Option<String> {
        if self.scale <= 0 || self.value < 0 {
            return None;
        }
        let seconds = self.value / i64::from(self.scale);
        Some(format!("at {:02}m{:02}s", seconds / 60, seconds % 60))
    }
}

pub(super) fn validate(mut file: impl Read + Seek, extension: &str) -> Result<()> {
    let size = file.seek(SeekFrom::End(0))?;
    file.rewind()?;
    let mut header = [0; 12];
    file.read_exact(&mut header)?;
    let valid = match extension {
        "mov" | "mp4" | "m4v" | "3gp" => {
            let first = &header[4..8];
            ensure!(
                matches!(
                    first,
                    b"ftyp" | b"moov" | b"mdat" | b"free" | b"wide" | b"skip"
                ),
                "Invalid movie"
            );
            Movie::default().inspect(&mut file, 0, size, 0)?
        }
        "avi" => header.starts_with(b"RIFF") && &header[8..] == b"AVI ",
        "mkv" | "webm" => header.starts_with(&[0x1a, 0x45, 0xdf, 0xa3]),
        "ogv" => header.starts_with(b"OggS\0"),
        "mpg" | "mpeg" => header.starts_with(&[0, 0, 1, 0xba]),
        _ => false,
    };
    ensure!(valid, "Invalid video");
    Ok(())
}

#[cfg(any(not(target_os = "macos"), test))]
pub(super) fn validate_audio(mut file: impl Read + Seek, extension: &str) -> Result<()> {
    let size = file.seek(SeekFrom::End(0))?;
    file.rewind()?;
    let header = read::<12>(&mut file)?;
    let valid = match extension {
        "m4a" => {
            ensure!(
                matches!(
                    &header[4..8],
                    b"ftyp" | b"moov" | b"mdat" | b"free" | b"wide"
                ),
                "Invalid audio"
            );
            let mut movie = Movie::default();
            movie.inspect(&mut file, 0, size, 0)?;
            movie.audio && movie.media
        }
        "aac" | "mp3" => {
            header.starts_with(b"ID3")
                || header.starts_with(b"ADIF")
                || (header[0] == 0xff && header[1] & 0xe0 == 0xe0)
        }
        "ogg" | "oga" | "opus" => header.starts_with(b"OggS\0"),
        "flac" => header.starts_with(b"fLaC") || header.starts_with(b"ID3"),
        "wave" | "wav" => {
            matches!(&header[..4], b"RIFF" | b"RF64" | b"RIFX") && &header[8..] == b"WAVE"
        }
        "aif" | "aiff" => header.starts_with(b"FORM") && matches!(&header[8..], b"AIFF" | b"AIFC"),
        "caf" => header.starts_with(b"caff"),
        _ => false,
    };
    ensure!(valid, "Invalid audio");
    Ok(())
}

#[derive(Default)]
struct Movie {
    boxes: usize,
    video: bool,
    #[cfg(any(not(target_os = "macos"), test))]
    audio: bool,
    media: bool,
}

impl Movie {
    fn inspect(
        &mut self,
        file: &mut (impl Read + Seek),
        mut at: u64,
        end: u64,
        depth: usize,
    ) -> Result<bool> {
        ensure!(depth <= 6, "Invalid movie structure");
        while at < end {
            self.boxes += 1;
            ensure!(
                self.boxes <= 8192 && end - at >= 8,
                "Invalid movie structure"
            );
            file.seek(SeekFrom::Start(at))?;
            let size = u32::from_be_bytes(read(file)?);
            let tag = read::<4>(file)?;
            let length = match size {
                0 => end - at,
                1 => u64::from_be_bytes(read(file)?),
                _ => u64::from(size),
            };
            let header = if size == 1 { 16 } else { 8 };
            ensure!(length >= header && length <= end - at, "Invalid movie size");
            let body = at + header;
            at += length;
            match &tag {
                b"moov" | b"trak" | b"mdia" | b"minf" | b"dinf" => {
                    self.inspect(file, body, at, depth + 1)?;
                }
                b"mdat" if depth == 0 && body < at => self.media = true,
                b"hdlr" if depth == 3 && at - body >= 12 => {
                    let handler = read::<12>(file)?;
                    self.video |= &handler[8..] == b"vide";
                    #[cfg(any(not(target_os = "macos"), test))]
                    {
                        self.audio |= &handler[8..] == b"soun";
                    }
                }
                b"dref" => validate_references(file, at - body)?,
                b"rmra" | b"rmda" | b"rdrf" | b"cmov" | b"pssh" => {
                    anyhow::bail!("Unsupported movie references")
                }
                _ => {}
            }
        }
        Ok(self.video && self.media)
    }
}

fn validate_references(file: &mut impl Read, length: u64) -> Result<()> {
    ensure!(
        length >= 8 && read::<4>(file)? == [0; 4],
        "Invalid media references"
    );
    let count = u32::from_be_bytes(read(file)?);
    ensure!(
        count <= 64 && length == 8 + 12 * u64::from(count),
        "Invalid media references"
    );
    for _ in 0..count {
        let size = u32::from_be_bytes(read(file)?);
        let kind = read::<4>(file)?;
        let flags = u32::from_be_bytes(read(file)?);
        ensure!(
            size == 12 && matches!(&kind, b"url " | b"alis") && flags == 1,
            "External media references are unavailable"
        );
    }
    Ok(())
}

fn read<const N: usize>(file: &mut impl Read) -> Result<[u8; N]> {
    let mut bytes = [0; N];
    file.read_exact(&mut bytes)?;
    Ok(bytes)
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;
    use std::io::Cursor;

    fn atom(tag: &[u8; 4], body: &[u8]) -> Vec<u8> {
        let size = (body.len() as u32 + 8).to_be_bytes();
        [size.as_slice(), tag, body].concat()
    }

    fn movie(handler: &[u8; 4], reference: &[u8], extra: &[u8]) -> Vec<u8> {
        let mut children = atom(b"hdlr", &[[0; 8].as_slice(), handler].concat());
        let entries = [[0, 0, 0, 0, 0, 0, 0, 1].as_slice(), reference].concat();
        children.extend(atom(b"minf", &atom(b"dinf", &atom(b"dref", &entries))));
        let mut tracks = atom(b"trak", &atom(b"mdia", &children));
        tracks.extend(extra);
        [
            atom(b"ftyp", b"isom\0\0\0\0"),
            atom(b"moov", &tracks),
            atom(b"mdat", &[1]),
        ]
        .concat()
    }

    pub(crate) fn local_movie() -> Vec<u8> {
        movie(b"vide", &atom(b"url ", &1u32.to_be_bytes()), &[])
    }

    #[test]
    fn current_frame_keeps_its_own_timescale_and_the_end_targets_the_final_frame() {
        let time = |value, scale| Time { value, scale };
        let duration = time(66, 1);
        let paused = time(1_979, 30);
        assert_eq!(paused.bounded(duration), Some(paused));
        let end = duration.bounded(duration).unwrap();
        assert_eq!(end, time(39_599_999, 600_000));
        assert_eq!(end.context().as_deref(), Some("at 01m05s"));
        assert_eq!(time(-2, 600).bounded(duration), Some(time(0, 600)));
        assert_eq!(paused.bounded(Time::default()), Some(paused));
        assert!(Time::default().bounded(duration).is_none());
        assert!(time(-1, 600).context().is_none());
    }

    #[test]
    fn the_local_player_rejects_disguised_playlists_and_external_audio_sources() {
        let playlist =
            b"#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=100\nhttps://example.invalid/other.wav";
        for extension in ["mp3", "wav", "ogg", "caf", "aac", "flac", "m4a", "aif"] {
            assert!(validate_audio(Cursor::new(playlist), extension).is_err());
        }
        validate_audio(Cursor::new(b"RIFF\x04\0\0\0WAVE"), "wav").unwrap();
        let local = atom(b"url ", &1u32.to_be_bytes());
        validate_audio(Cursor::new(movie(b"soun", &local, &[])), "m4a").unwrap();
        let remote = atom(b"url ", b"\0\0\0\0file:///elsewhere");
        assert!(validate_audio(Cursor::new(movie(b"soun", &remote, &[])), "m4a").is_err());
    }

    #[test]
    fn only_self_contained_movies_with_a_video_handler_reach_the_decoder() {
        let local = atom(b"url ", &1u32.to_be_bytes());
        let valid = local_movie();
        validate(Cursor::new(&valid), "mp4").unwrap();
        validate(
            Cursor::new(movie(b"vide", &atom(b"alis", &[0, 0, 0, 1]), &[])),
            "mov",
        )
        .unwrap();
        for bytes in [
            b"#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=100\nfile:///other.mp4".to_vec(),
            b"\xef\xbb\xbf  #EXTM3U\nhttps://example.invalid/playlist".to_vec(),
            movie(b"soun", &local, &[]),
            movie(b"vide", &atom(b"url ", b"\0\0\0\0file:///elsewhere"), &[]),
            movie(b"vide", &atom(b"alis", &[0; 4]), &[]),
            movie(b"vide", &local, &atom(b"rmra", &[])),
            valid[..valid.len() - 1].to_vec(),
            [
                valid.clone(),
                atom(b"free", b"").into_iter().take(4).collect(),
            ]
            .concat(),
        ] {
            assert!(validate(Cursor::new(bytes), "mov").is_err());
        }
        assert!(validate(Cursor::new(valid), "webm").is_err());
    }
}
