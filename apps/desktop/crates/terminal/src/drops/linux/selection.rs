use super::Payload;
use crate::drops::MAX_BYTES;
use anyhow::{Result, bail, ensure};
use gpui::BackgroundExecutor;
use std::time::{Duration, Instant};
use x11rb::{
    connection::Connection,
    protocol::{
        Event,
        xproto::{
            Atom, AtomEnum, ConnectionExt, CreateWindowAux, GetPropertyReply, Window, WindowClass,
        },
    },
    rust_connection::RustConnection,
};

x11rb::atom_manager! {
    Atoms: Names {
        XdndSelection,
        TARGETS,
        UTF8_STRING,
        Uri: b"text/uri-list",
        Plain: b"text/plain",
        Utf8: b"text/plain;charset=utf-8",
        Utf8Caps: b"text/plain;charset=UTF-8",
    }
}

struct Read {
    connection: RustConnection,
    window: Window,
    atoms: Atoms,
    executor: BackgroundExecutor,
    owner: Window,
    started: Instant,
}

pub(super) async fn read(executor: BackgroundExecutor) -> Result<Payload> {
    let (connection, screen) = x11rb::connect(None)?;
    let atoms = Atoms::new(&connection)?.reply()?;
    let owner = connection
        .get_selection_owner(atoms.XdndSelection)?
        .reply()?
        .owner;
    ensure!(owner != x11rb::NONE);
    let window = connection.generate_id()?;
    connection
        .create_window(
            x11rb::COPY_DEPTH_FROM_PARENT,
            window,
            connection.setup().roots[screen].root,
            0,
            0,
            1,
            1,
            0,
            WindowClass::INPUT_ONLY,
            x11rb::COPY_FROM_PARENT,
            &CreateWindowAux::default(),
        )?
        .check()?;
    let offer = Read {
        connection,
        window,
        atoms,
        executor,
        owner,
        started: Instant::now(),
    };
    let names = &offer.atoms;
    let targets = offer.request(names.TARGETS, 128).await?;
    ensure!(targets.type_ == Atom::from(AtomEnum::ATOM));
    let available = targets
        .value32()
        .ok_or_else(|| anyhow::anyhow!("Invalid drag formats"))?
        .collect::<Vec<_>>();
    let target = names
        .choose(&available)
        .ok_or_else(|| anyhow::anyhow!("No supported drag format"))?;
    let value = offer.request(target, (MAX_BYTES / 4) as u32).await?;
    ensure!(value.format == 8 && value.type_ == target);
    decode(&value.value, target == names.Uri).ok_or_else(|| anyhow::anyhow!("Invalid drag data"))
}

impl Atoms {
    fn choose(&self, available: &[Atom]) -> Option<Atom> {
        [
            self.Uri,
            self.UTF8_STRING,
            self.Utf8,
            self.Utf8Caps,
            self.Plain,
        ]
        .into_iter()
        .find(|target| available.contains(target))
    }
}

impl Read {
    async fn request(&self, target: Atom, limit: u32) -> Result<GetPropertyReply> {
        let connection = &self.connection;
        let selection = self.atoms.XdndSelection;
        connection.convert_selection(
            self.window,
            selection,
            target,
            target,
            x11rb::CURRENT_TIME,
        )?;
        connection.flush()?;
        while self.started.elapsed() < Duration::from_secs(1) {
            match connection.poll_for_event()? {
                Some(Event::SelectionNotify(event)) => {
                    ensure!(
                        event.requestor == self.window
                            && event.selection == selection
                            && event.target == target
                            && event.property == target
                    );
                    let data = connection
                        .get_property(true, self.window, target, AtomEnum::ANY, 0, limit)?
                        .reply()?;
                    ensure!(
                        data.bytes_after == 0
                            && connection.get_selection_owner(selection)?.reply()?.owner
                                == self.owner
                    );
                    return Ok(data);
                }
                Some(_) => continue,
                None => self.executor.timer(Duration::from_millis(4)).await,
            }
        }
        bail!("Drag did not supply its data")
    }
}

fn decode(data: &[u8], uri: bool) -> Option<Payload> {
    if !uri {
        return Payload::decode(data, false);
    }
    let mut urls = std::str::from_utf8(data)
        .ok()?
        .lines()
        .filter(|line| !line.is_empty() && !line.starts_with('#'));
    let url = urls.next()?;
    if urls.next().is_some() {
        return None;
    }
    Payload::decode(url.as_bytes(), true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::clipboard::Shell;

    #[test]
    fn uri_lists_keep_a_single_escaped_web_address() {
        let data = b"# comment\r\nhttps://example.com/?a=1&b=2#abc\r\n";
        assert_eq!(
            decode(data, true).unwrap().into_paste(Shell::Unix),
            r"https://example.com/\?a=1\&b=2\#abc"
        );
        for data in [
            "#empty",
            "https://host/\nhttps://second",
            "file:///work",
            "not-a-url",
        ] {
            assert!(decode(data.as_bytes(), true).is_none());
        }
    }

    #[test]
    fn plain_text_retains_lines_and_cannot_include_control_sequences() {
        assert_eq!(
            decode(b"one\ntwo", false).unwrap().into_paste(Shell::Unix),
            "one\ntwo"
        );
        assert!(decode(b"\x1b[201~", false).is_none());
    }
}
