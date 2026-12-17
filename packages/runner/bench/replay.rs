use harness_bench_replay::{Api, Config, Replay, Scenario};
use std::io::{self, Write};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut args = std::env::args().skip(1);
    let sessions = args.next().ok_or("missing sessions")?.parse()?;
    let turns = args.next().ok_or("missing turns")?.parse()?;
    let api = match args.next().as_deref() {
        None | Some("codex") => Api::Responses,
        Some("claude-code") => Api::Claude,
        Some("gemini") => Api::Gemini,
        Some("opencode-acp") => Api::OpenCode,
        Some("antigravity-acp") => Api::Antigravity,
        _ => return Err("unknown harness".into()),
    };
    let scenario = match args.next().as_deref() {
        None | Some("text") => Scenario::Normal,
        Some("cancel") => Scenario::Cancel,
        Some("mcp") => Scenario::Mcp,
        _ => return Err("unsupported workload".into()),
    };
    let replay = Replay::configured(Config {
        scenario,
        api,
        sessions,
        turns,
        concurrency: sessions,
        ..Config::default()
    })?;
    println!("{}", replay.base_url());
    io::stdout().flush()?;
    io::stdin().read_line(&mut String::new())?;
    println!("{}", replay.finish()?);
    Ok(())
}
