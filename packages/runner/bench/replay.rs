use harness_bench_replay::{Config, Replay};
use std::io::{self, Write};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut args = std::env::args().skip(1);
    let sessions = args.next().ok_or("missing sessions")?.parse()?;
    let turns = args.next().ok_or("missing turns")?.parse()?;
    let replay = Replay::configured(Config {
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
