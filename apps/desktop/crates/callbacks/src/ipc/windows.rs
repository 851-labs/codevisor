#[path = "security.rs"]
mod security;

use std::{io, mem, time::Duration};
use tokio::net::windows::named_pipe::{ClientOptions, NamedPipeClient, NamedPipeServer};
use windows_sys::Win32::Foundation::{ERROR_NO_DATA, ERROR_PIPE_BUSY};

const BUSY_RETRY: Duration = Duration::from_millis(10);

pub(super) struct Incoming {
    name: String,
    user: String,
    next: NamedPipeServer,
}

impl Incoming {
    pub(super) fn bind(channel: &str) -> io::Result<Self> {
        let user = security::user()?;
        let name = address(channel, &user);
        let next = security::create(&name, &user, true)?;
        Ok(Self { name, user, next })
    }

    pub(super) async fn accept(&mut self) -> io::Result<NamedPipeServer> {
        loop {
            let result = self.next.connect().await;
            let next = security::create(&self.name, &self.user, false)?;
            let stream = mem::replace(&mut self.next, next);
            match result {
                Ok(()) => return Ok(stream),
                Err(e) if e.raw_os_error() == Some(ERROR_NO_DATA as i32) => continue,
                Err(e) => return Err(e),
            }
        }
    }
}

pub(super) async fn connect(channel: &str) -> io::Result<NamedPipeClient> {
    let user = security::user()?;
    let name = address(channel, &user);
    loop {
        match ClientOptions::new().open(&name) {
            Ok(client) => {
                security::verify_owner(&client, &user)?;
                return Ok(client);
            }
            Err(e) if e.raw_os_error() == Some(ERROR_PIPE_BUSY as i32) => {
                tokio::time::sleep(BUSY_RETRY).await;
            }
            Err(e) => return Err(e),
        }
    }
}

fn address(channel: &str, user: &str) -> String {
    format!(r"\\.\pipe\{channel}.{user}")
}
