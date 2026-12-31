use std::{
    sync::{Arc, OnceLock},
    time::Duration,
};

use anyhow::{Context, Result};
use codevisor_net::{NetAddr, NetConfig, NetEndpoint, PathPolicy, RelaySpec, endpoint_id_for};
use tokio::runtime::{Builder, Runtime};

use crate::{
    bridge,
    bytes::{given, put, text, wanted},
};

const WORKERS: usize = 2;
const CLOSING: Duration = Duration::from_secs(5);
const ENDED: i64 = -1;
const REFUSED: i64 = -2;

struct Plan {
    config: NetConfig,
    service: Vec<u8>,
}

struct Tunnel {
    endpoint: NetEndpoint,
    service: Vec<u8>,
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn codevisor_net_endpoint_id(
    secret: *const u8,
    secret_length: usize,
    out: *mut u8,
    out_length: usize,
) -> u64 {
    let Ok(secret) = <[u8; 32]>::try_from(unsafe { given(secret, secret_length) }) else { return 0 };
    put(&endpoint_id_for(&secret), unsafe { wanted(out, out_length) }) as u64
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn codevisor_net_plan(
    secret: *const u8,
    secret_length: usize,
    policy: *const u8,
    policy_length: usize,
    service: *const u8,
    service_length: usize,
) -> u64 {
    let secret = <[u8; 32]>::try_from(unsafe { given(secret, secret_length) });
    let policy = text(unsafe { given(policy, policy_length) }).parse::<PathPolicy>();
    let service = unsafe { given(service, service_length) }.to_vec();
    let (Ok(secret_key), Ok(path_policy)) = (secret, policy) else { return 0 };
    let config = NetConfig {
        secret_key,
        relays: vec![],
        trust_anchors_pem: vec![],
        bind_addrs: vec![],
        path_policy,
        alpns: vec![service.clone()],
    };
    Box::into_raw(Box::new(Plan { config, service })) as u64
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn codevisor_net_plan_relay(plan: u64, url: *const u8, length: usize, quic_port: u32) {
    let url = text(unsafe { given(url, length) });
    let quic_port = u16::try_from(quic_port).ok().filter(|port| *port != 0);
    unsafe { planned(plan) }.config.relays.push(RelaySpec { url, quic_port });
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn codevisor_net_plan_trust(plan: u64, pem: *const u8, length: usize) {
    unsafe { planned(plan).config.trust_anchors_pem.push(text(given(pem, length))) };
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn codevisor_net_plan_address(plan: u64, address: *const u8, length: usize) {
    unsafe { planned(plan).config.bind_addrs.push(text(given(address, length))) };
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn codevisor_net_bind(plan: u64, problem: *mut u8, problem_length: usize) -> u64 {
    let Plan { config, service } = *unsafe { Box::from_raw(plan as *mut Plan) };
    let bound = runtime().and_then(|runtime| runtime.block_on(NetEndpoint::bind(config)));
    match bound {
        Ok(endpoint) => Arc::into_raw(Arc::new(Tunnel { endpoint, service })) as u64,
        Err(error) => {
            tell(&error, unsafe { wanted(problem, problem_length) });
            0
        }
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn codevisor_net_share(tunnel: u64) -> u64 {
    unsafe { Arc::increment_strong_count(tunnel as *const Tunnel) };
    tunnel
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn codevisor_net_release(tunnel: u64) {
    let Ok(runtime) = runtime() else { return };
    let _entered = runtime.enter();
    drop(unsafe { Arc::from_raw(tunnel as *const Tunnel) });
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn codevisor_net_close(tunnel: u64) {
    let Ok(runtime) = runtime() else { return };
    let tunnel = unsafe { known(tunnel) };
    let _ = runtime.block_on(async { tokio::time::timeout(CLOSING, tunnel.endpoint.close()).await });
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn codevisor_net_next_address(tunnel: u64, out: *mut u8, out_length: usize) -> u64 {
    let Ok(runtime) = runtime() else { return 0 };
    match runtime.block_on(unsafe { known(tunnel) }.endpoint.next_addr()) {
        Ok(address) => put(&lines_of(&address), unsafe { wanted(out, out_length) }) as u64,
        Err(_) => 0,
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn codevisor_net_is_reachable(tunnel: u64, patience_ms: u64) -> i32 {
    let Ok(runtime) = runtime() else { return 0 };
    let patience = Duration::from_millis(patience_ms);
    runtime.block_on(unsafe { known(tunnel) }.endpoint.online(patience)).is_ok().into()
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn codevisor_net_accept(
    tunnel: u64,
    socket: u64,
    remote: *mut u8,
    remote_length: usize,
    problem: *mut u8,
    problem_length: usize,
) -> i64 {
    let Ok(runtime) = runtime() else { return ENDED };
    let tunnel = unsafe { known(tunnel) };
    let problem = unsafe { wanted(problem, problem_length) };
    let accepted = runtime.block_on(async {
        let Some(connection) = tunnel.endpoint.accept().await? else { return Ok(None) };
        let remote_id = connection.remote_id();
        let end = bridge::local_end(connection, &tunnel.service, socket)?;
        anyhow::Ok(Some((remote_id, end)))
    });
    match accepted {
        Ok(Some((remote_id, end))) => {
            put(&remote_id, unsafe { wanted(remote, remote_length) });
            end
        }
        Ok(None) => ENDED,
        Err(error) => {
            tell(&error, problem);
            REFUSED
        }
    }
}

fn runtime() -> Result<&'static Runtime> {
    static RUNTIME: OnceLock<Result<Runtime, String>> = OnceLock::new();
    let made = RUNTIME.get_or_init(|| {
        let built = Builder::new_multi_thread().worker_threads(WORKERS).enable_all().thread_name("tunnel").build();
        built.map_err(|error| error.to_string())
    });
    made.as_ref().map_err(|error| anyhow::anyhow!(error.clone())).context("starting the tunnel")
}

unsafe fn planned<'a>(plan: u64) -> &'a mut Plan {
    unsafe { &mut *(plan as *mut Plan) }
}

unsafe fn known<'a>(tunnel: u64) -> &'a Tunnel {
    unsafe { &*(tunnel as *const Tunnel) }
}

fn lines_of(address: &NetAddr) -> String {
    let relay = address.relay_url.clone().unwrap_or_default();
    let known = [address.endpoint_id.clone(), relay];
    known.into_iter().chain(address.direct_addrs.iter().cloned()).collect::<Vec<_>>().join("\n")
}

fn tell(error: &anyhow::Error, problem: &mut [u8]) {
    problem.fill(0);
    let room = problem.len().saturating_sub(1);
    put(&format!("{error:#}"), &mut problem[..room]);
}
