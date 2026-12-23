use std::{io::Write, sync::OnceLock};

// Only fixed milestones may reach stderr, even when relay or HTTP errors
// contain addresses, headers, credentials or body data.
#[derive(Debug)]
pub(crate) enum Event {
    BridgeReady,
    LocalProtocolError,
    LocalRouteDenied,
    SessionRequested,
    SessionRegistered,
    SessionRejected,
    SessionInvalid,
    ProxyReceived,
    AuthenticationMissing,
    AuthenticationDuplicate,
    SessionUnavailable,
    AuthenticationUnknown,
    AuthenticationAccepted,
    HostMissingOrDuplicate,
    InvalidDestination,
    HostMismatch,
    SelfTarget,
    OriginDenied,
    SiteAuthorizationDenied,
    InvalidFraming,
    UnsupportedRequest,
    InvalidHopHeaders,
    OpeningStream,
    StreamOpened,
    InitialCredit,
    FirstSend,
    FirstReceive,
    MachineClosed,
    MachineChallenge,
    MachineDenied,
    MachineGatewayError,
    MachineResponse,
    RelayError,
    InvalidResponse,
    Timeout,
    TunnelEstablished,
    TunnelEnded,
    TunnelError,
    Revoked,
}

impl Event {
    pub(crate) fn trace(self) {
        static ENABLED: OnceLock<bool> = OnceLock::new();
        if cfg!(debug_assertions)
            && *ENABLED.get_or_init(|| {
                std::env::var_os("CODEVISOR_DESKTOP_PROXY_TRACE").as_deref()
                    == Some(std::ffi::OsStr::new("1"))
            })
        {
            let _ = writeln!(std::io::stderr().lock(), "[desktop-proxy] {self:?}");
        }
    }
}
