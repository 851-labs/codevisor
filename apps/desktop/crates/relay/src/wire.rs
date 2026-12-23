use anyhow::{Context, Result, bail, ensure};
use codevisor_net::MAX_MESSAGE_BYTES;
use flate2::{Decompress, FlushDecompress, Status};
use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Header {
    pub machine_id: String,
    pub frame: Frame,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Frame {
    pub channel_id: String,
    pub seq: u64,
    #[serde(flatten)]
    pub kind: Kind,
}

#[derive(Serialize, Deserialize)]
#[serde(tag = "t", rename_all = "lowercase", rename_all_fields = "camelCase")]
pub enum Kind {
    Open { ephemeral_key: String },
    Credit { bytes: usize },
    Data,
    Close { reason: String },
}

pub fn append(
    buf: &mut Vec<u8>,
    machine: &str,
    id: &str,
    seq: u64,
    kind: Kind,
    data: &[u8],
) -> Result<()> {
    let header = Header {
        machine_id: machine.to_owned(),
        frame: Frame {
            channel_id: id.to_owned(),
            seq,
            kind,
        },
    };
    let start = buf.len();
    buf.extend_from_slice(&[0; 4]);
    serde_json::to_writer(&mut *buf, &header)?;
    let len = u32::try_from(buf.len() - start - 4)?;
    buf[start..start + 4].copy_from_slice(&len.to_be_bytes());
    buf.extend_from_slice(&u32::try_from(data.len())?.to_be_bytes());
    buf.extend_from_slice(data);
    ensure!(buf.len() <= MAX_MESSAGE_BYTES, "Message too large");
    Ok(())
}

pub fn decode(
    mut input: &[u8],
    mut receive: impl FnMut(Header, &[u8]) -> Result<()>,
) -> Result<()> {
    ensure!(!input.is_empty(), "Empty tunnel message");
    while !input.is_empty() {
        let header = field(&mut input)?;
        ensure!(header.len() <= 8192, "Oversized channel header");
        receive(serde_json::from_slice(header)?, field(&mut input)?)?;
    }
    Ok(())
}

fn field<'a>(input: &mut &'a [u8]) -> Result<&'a [u8]> {
    let bytes = input.split_off(..4).context("Missing length")?;
    let len = u32::from_be_bytes(bytes.try_into()?) as usize;
    input.split_off(..len).context("Truncated envelope")
}

pub fn unframe<T: serde::de::DeserializeOwned>(data: &[u8]) -> Result<T> {
    match data {
        [0, body @ ..] => Ok(serde_json::from_slice(body)?),
        [1, body @ ..] => {
            let mut inflater = Decompress::new(false);
            let mut out = Vec::new();
            let mut block = [0; 16384];
            loop {
                let before = inflater.total_out();
                let status = inflater.decompress(
                    &body[inflater.total_in() as usize..],
                    &mut block,
                    FlushDecompress::None,
                )?;
                ensure!(
                    inflater.total_out() <= MAX_MESSAGE_BYTES as u64,
                    "Oversized compressed frame"
                );
                out.extend_from_slice(&block[..(inflater.total_out() - before) as usize]);
                if status == Status::StreamEnd {
                    ensure!(
                        inflater.total_in() as usize == body.len(),
                        "Trailing compressed bytes"
                    );
                    return Ok(serde_json::from_slice(&out)?);
                }
                ensure!(inflater.total_out() > before, "Truncated compressed frame");
            }
        }
        _ => bail!("Invalid compression marker"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};

    #[test]
    fn reads_node_raw_deflate_and_rejects_incomplete_or_extended_payloads() {
        let mut frame = vec![
            1, 171, 86, 202, 206, 204, 75, 81, 178, 82, 74, 206, 40, 205, 203, 86, 210, 81, 74, 73,
            44, 73, 4, 114, 35, 3, 149, 106, 1,
        ];
        assert_eq!(
            unframe::<Value>(&frame).unwrap(),
            json!({"kind":"chunk","data":"YQ"})
        );
        for end in 0..frame.len() {
            assert!(unframe::<Value>(&frame[..end]).is_err());
        }
        frame.push(0);
        assert!(unframe::<Value>(&frame).is_err());
        assert!(unframe::<Value>(b"\x02{}").is_err());
    }

    #[test]
    fn rejects_truncated_envelopes_and_impossible_lengths() -> Result<()> {
        let mut bytes = vec![];
        append(&mut bytes, "machine", "ch", 1, Kind::Data, b"box")?;
        for end in 0..bytes.len() {
            assert!(decode(&bytes[..end], |_, _| Ok(())).is_err());
        }
        bytes[..4].fill(255);
        assert!(decode(&bytes, |_, _| Ok(())).is_err());
        Ok(())
    }

    #[test]
    fn limits_inflated_frames_even_if_the_wire_message_is_small() -> Result<()> {
        use std::io::Write;
        // Both inputs are valid JSON. Only the second is over the decoded frame limit.
        for size in [MAX_MESSAGE_BYTES, MAX_MESSAGE_BYTES + 1] {
            let mut encoder =
                flate2::write::DeflateEncoder::new(vec![1], flate2::Compression::fast());
            encoder.write_all(b"0")?;
            encoder.write_all(&vec![b' '; size - 1])?;
            let data = encoder.finish()?;
            let result = unframe::<u8>(&data);
            if size == MAX_MESSAGE_BYTES {
                assert_eq!(result?, 0);
            } else {
                assert!(result.is_err());
            }
        }
        Ok(())
    }
}
