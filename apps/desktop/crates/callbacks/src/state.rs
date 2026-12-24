use crate::valid_scheme;

const GITHUB_FLOW_LENGTH: usize = 32;
const GITHUB_NONCE_LENGTH: usize = 16;
const S256_CHALLENGE_LENGTH: usize = 43;

struct State<'a> {
    flow: &'a str,
    nonce: &'a str,
    challenge: Option<&'a str>,
}

pub fn plugin_return_state<'a>(
    state: &'a str,
    scheme: &str,
    flow: &str,
    origin: &str,
) -> Option<&'a str> {
    let parsed = State::parse(state, scheme)?;
    if parsed.flow != flow || !valid_scheme(scheme) {
        return None;
    }

    let Some(challenge) = parsed.challenge else {
        return Some(state);
    };
    if origin != "https://github.com"
        || flow.len() != GITHUB_FLOW_LENGTH
        || parsed.nonce.len() != GITHUB_NONCE_LENGTH
        || challenge.len() != S256_CHALLENGE_LENGTH
        || !identifier(challenge)
    {
        return None;
    }
    Some(state.rsplit_once('.')?.0)
}

pub(super) fn valid_return(state: &str, scheme: &str) -> bool {
    State::parse(state, scheme).is_some_and(|parsed| parsed.challenge.is_none())
}

impl<'a> State<'a> {
    fn parse(raw: &'a str, scheme: &str) -> Option<Self> {
        let mut parts = raw.split('.');
        let flow = parts.next()?;
        let target = parts.next()?;
        let nonce = parts.next()?;
        let challenge = parts.next();
        if target != scheme
            || !(16..=64).contains(&flow.len())
            || !(8..=64).contains(&nonce.len())
            || !identifier(flow)
            || !identifier(nonce)
            || parts.next().is_some()
        {
            return None;
        }
        Some(Self {
            flow,
            nonce,
            challenge,
        })
    }
}

fn identifier(value: &str) -> bool {
    value
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
}
