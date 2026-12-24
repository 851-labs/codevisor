use crate::{machine::Enrollment, operation::failure};
use desktop_core::ServerError;
use std::time::Instant;

pub(crate) struct Installing {
    pub destination: String,
    pub desktop: bool,
    pub started: Instant,
}

impl Installing {
    pub fn new(request: &Enrollment) -> Self {
        Self {
            destination: request.destination(),
            desktop: request.desktop,
            started: Instant::now(),
        }
    }
}

pub(crate) fn enrollment_failure(error: &anyhow::Error) -> String {
    let Some(server) = error.downcast_ref::<ServerError>() else {
        return failure(
            error,
            "Couldn’t confirm the installation. Check Machines before trying again.",
        );
    };
    let message = server.message.to_ascii_lowercase();
    let help = match server.status.as_u16() {
        409 if message.contains("already connected") => {
            "This host is already linked to a Codevisor account. Check its sign-in before trying again."
        }
        409 => "Connect this server to Codevisor Cloud before adding a machine.",
        501 => "Check that this server supports adding machines and has an SSH client installed.",
        502 if message.contains("remote host identification has changed")
            || message.contains("host key verification failed")
            || message.contains("host key has changed") =>
        {
            "SSH could not verify the host key. Verify the fingerprint with the host administrator before reviewing the SSH known_hosts entry on the connected server."
        }
        502 if message.contains("permission denied") => {
            "SSH authentication failed. Check the username and the keys available to the connected server. Password prompts aren’t supported."
        }
        502 if message.contains("could not resolve hostname") => {
            "The connected server couldn’t resolve this SSH host. Check the hostname or alias in its SSH configuration."
        }
        502 if message.contains("timed out") || message.contains("connection refused") => {
            "SSH couldn’t reach this host. Check its address, port and firewall from the connected server."
        }
        502 if message.contains("this host needs curl") => {
            "The SSH host needs curl before Codevisor can be installed."
        }
        504 => {
            "Codevisor was installed, but the machine hasn’t appeared on your account. Check its Cloud connection and refresh Machines before trying again."
        }
        _ => {
            return failure(
                error,
                "Couldn’t add this machine. Check the SSH destination, key and firewall.",
            );
        }
    };
    format!("{help} ({})", server.status.as_u16())
}
