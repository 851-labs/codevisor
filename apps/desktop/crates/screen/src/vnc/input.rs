use crate::input::{Input, Pointer};

pub(super) fn encode(input: Input, (width, height): (u32, u32), buttons: &mut u8) -> Vec<u8> {
    let mut bytes = Vec::new();
    let mut pointer = |p: Pointer, mask: u8| {
        let pixel = |v: f32, n: u32| ((v * n as f32) as u32).min(n.saturating_sub(1)) as u16;
        bytes.extend([5, mask]);
        bytes.extend(pixel(p.x, width).to_be_bytes());
        bytes.extend(pixel(p.y, height).to_be_bytes());
    };
    match input {
        Input::Move(p, _) => pointer(p, *buttons),
        Input::Button(p, b, down, ..) => {
            let mask = [1, 4, 2][b as usize];
            if down {
                *buttons |= mask;
            } else {
                *buttons &= !mask;
            }
            pointer(p, *buttons);
        }
        Input::Scroll(p, x, y, _) => {
            for (delta, mask) in [(y, 8), (x, 32)] {
                if delta == 0 {
                    continue;
                }
                let wheel = if delta > 0 { mask } else { mask * 2 };
                for _ in 0..((delta.unsigned_abs() + 10) / 20).clamp(1, 8) {
                    pointer(p, *buttons | wheel);
                    pointer(p, *buttons);
                }
            }
        }
        Input::Key(key, down, ..) if key.sym != 0 => key_event(&mut bytes, key.sym, down),
        Input::Key(..) => {}
        Input::Text(text) => {
            for scalar in text.replace("\r\n", "\n").chars() {
                let sym = match scalar as u32 {
                    8 => 0xff08,
                    9 => 0xff09,
                    10 | 13 => 0xff0d,
                    27 => 0xff1b,
                    127 => 0xffff,
                    n @ 0..=31 => n + 64,
                    n @ 32..=255 => n,
                    n => 0x0100_0000 | n,
                };
                key_event(&mut bytes, sym, true);
                key_event(&mut bytes, sym, false);
            }
        }
    }
    bytes
}

fn key_event(bytes: &mut Vec<u8>, sym: u32, down: bool) {
    bytes.extend([4, u8::from(down), 0, 0]);
    bytes.extend(sym.to_be_bytes());
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{input::Key, vnc::output::Output};
    use futures::StreamExt;
    use serde_json::json;
    use tokio::io::AsyncWriteExt;
    use tokio_tungstenite::tungstenite::Message;

    #[test]
    fn scroll_pulses_keep_pressed_buttons_and_clamp_screen_edges() {
        let p = Pointer { x: 1., y: 0. };
        let mut buttons = 0;
        let mut send = |event| {
            encode(event, (800, 600), &mut buttons)
                .as_chunks::<6>()
                .0
                .iter()
                .map(|e| {
                    assert_eq!(e[0], 5);
                    assert_eq!(e[2..], [3, 31, 0, 0]);
                    e[1]
                })
                .collect::<Vec<_>>()
        };
        assert_eq!(send(Input::Button(p, 1, true, 1, 0)), [4]);
        assert_eq!(send(Input::Scroll(p, 0, -20, 0)), [20, 4]);
        assert_eq!(send(Input::Scroll(p, 1, 1, 0)), [12, 4, 36, 4]);
        assert_eq!(send(Input::Button(p, 1, false, 1, 0)), [0]);
    }

    #[test]
    fn unicode_commits_emit_paired_keysyms_with_one_return_for_crlf() {
        let encoded = encode(Input::Text("Aé\r\n🦐".into()), (800, 600), &mut 0);
        assert_eq!(encoded.len(), 64);
        for (key, sym) in encoded
            .as_chunks::<16>()
            .0
            .iter()
            .zip([65u32, 233, 0xff0d, 0x101f990])
        {
            assert_eq!(&key[..4], &[4, 1, 0, 0]);
            assert_eq!(key[4..8], sym.to_be_bytes());
            assert_eq!(&key[8..12], &[4, 0, 0, 0]);
            assert_eq!(key[12..], sym.to_be_bytes());
        }
    }

    #[tokio::test]
    async fn key_and_pointer_releases_cannot_be_overtaken_by_the_lease_release() {
        let (mut output, mut rx) = Output::channel();
        let mut buttons = 1;
        let key = Key {
            mac: 0,
            hid: 4,
            sym: 97,
        };
        let point = Pointer { x: 0.5, y: 0.5 };
        for event in [
            Input::Key(key, false, false, 0),
            Input::Button(point, 0, false, 1, 0),
        ] {
            let msg = encode(event, (800, 600), &mut buttons);
            output.write_all(&msg).await.unwrap();
        }
        output.send(json!({"type":"release"})).await.unwrap();
        assert_eq!(
            rx.next().await,
            Some(Message::binary(vec![4, 0, 0, 0, 0, 0, 0, 97]))
        );
        assert_eq!(
            rx.next().await,
            Some(Message::binary(vec![5, 0, 1, 144, 1, 44]))
        );
        assert_eq!(
            rx.next().await,
            Some(Message::text(r#"{"type":"release"}"#))
        );
    }
}
