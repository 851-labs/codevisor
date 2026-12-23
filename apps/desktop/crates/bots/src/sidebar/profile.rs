use gpui::{App, AppContext, Global, Task};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet, HashMap},
    fs,
    io::{self, Write},
    path::{Path, PathBuf},
};
use tokio::sync::{mpsc, oneshot};
use uuid::Uuid;

#[derive(Clone, Default, Deserialize, Serialize, Eq, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub(super) struct Preferences {
    pub collapsed: BTreeSet<Uuid>,
    pub archived_expanded: bool,
    pub last_bot_id: Option<String>,
}

pub(super) struct Profile {
    machine: String,
    queue: mpsc::UnboundedSender<Command>,
}

#[derive(Default)]
struct Writers(HashMap<PathBuf, mpsc::UnboundedSender<Command>>);

impl Global for Writers {}

type Reply = oneshot::Sender<io::Result<()>>;

enum Command {
    Read(String, oneshot::Sender<Preferences>),
    Save(String, Preferences),
    Reset(Option<String>, Reply),
    Flush(Reply),
}

impl Profile {
    pub fn open(directory: &Path, machine: &str, cx: &mut App) -> Self {
        Self {
            machine: machine.to_owned(),
            queue: writer(directory, cx),
        }
    }

    pub fn read(&self) -> oneshot::Receiver<Preferences> {
        let (reply, receive) = oneshot::channel();
        let _ = self.queue.send(Command::Read(self.machine.clone(), reply));
        receive
    }

    pub fn save(&self, preferences: &Preferences) {
        let _ = self
            .queue
            .send(Command::Save(self.machine.clone(), preferences.clone()));
    }

    pub fn reset(directory: &Path, machine: Option<&str>, cx: &mut App) -> Task<io::Result<()>> {
        let (reply, receive) = oneshot::channel();
        let _ = writer(directory, cx).send(Command::Reset(machine.map(str::to_owned), reply));
        cx.background_spawn(async move {
            receive
                .await
                .map_err(|_| io::Error::other("Bot preferences unavailable"))?
        })
    }
}

fn writer(directory: &Path, cx: &mut App) -> mpsc::UnboundedSender<Command> {
    if let Some(queue) = cx.default_global::<Writers>().0.get(directory) {
        return queue.clone();
    }
    let (queue, commands) = mpsc::unbounded_channel();
    cx.background_spawn(run(directory.to_owned(), commands))
        .detach();
    let shutdown = queue.clone();
    cx.on_app_quit(move |_| {
        let (reply, receive) = oneshot::channel();
        let _ = shutdown.send(Command::Flush(reply));
        async move {
            if !matches!(receive.await, Ok(Ok(()))) {
                eprintln!("Could not finish saving bot preferences.");
            }
        }
    })
    .detach();
    cx.default_global::<Writers>()
        .0
        .insert(directory.to_owned(), queue.clone());
    queue
}

const FILE: &str = "bot-sidebar.json";
type Machines = BTreeMap<String, Preferences>;

struct Store {
    directory: PathBuf,
    machines: Option<Machines>,
    dirty: bool,
}

async fn run(directory: PathBuf, mut commands: mpsc::UnboundedReceiver<Command>) {
    let mut store = Store {
        machines: None,
        directory,
        dirty: false,
    };
    let mut batch = Vec::new();
    while commands.recv_many(&mut batch, 64).await > 0 {
        for command in batch.drain(..) {
            store.apply(command);
        }
        if let Err(error) = store.flush() {
            eprintln!("Could not save bot preferences. {error}");
        }
    }
}

impl Store {
    fn machines(&mut self) -> io::Result<&mut Machines> {
        // Retrying a failed load keeps a transient read error from replacing
        // every other machine's preferences with an empty document.
        match self.machines {
            Some(ref mut machines) => Ok(machines),
            None => Ok(self.machines.insert(load(&self.directory)?)),
        }
    }

    fn apply(&mut self, command: Command) {
        match command {
            Command::Read(machine, reply) => {
                let preferences = self
                    .machines()
                    .ok()
                    .and_then(|all| all.get(&machine))
                    .cloned();
                let _ = reply.send(preferences.unwrap_or_default());
            }
            Command::Save(machine, preferences) => match self.machines() {
                Ok(machines) => {
                    machines.insert(machine, preferences);
                    self.dirty = true;
                }
                Err(error) => eprintln!("Could not read bot preferences. {error}"),
            },
            Command::Reset(machine, reply) => {
                let _ = reply.send(self.reset(machine));
            }
            Command::Flush(reply) => {
                let _ = reply.send(self.flush());
            }
        }
    }

    fn reset(&mut self, machine: Option<String>) -> io::Result<()> {
        match machine {
            Some(id) => {
                self.machines()?.remove(&id);
            }
            None => self.machines = Some(Machines::new()),
        }
        self.dirty = true;
        self.flush()
    }

    fn flush(&mut self) -> io::Result<()> {
        let Some(machines) = self.machines.as_ref().filter(|_| self.dirty) else {
            return Ok(());
        };
        let path = self.directory.join(FILE);
        if machines.is_empty() {
            match fs::remove_file(path) {
                Err(error) if error.kind() != io::ErrorKind::NotFound => return Err(error),
                _ => {}
            }
        } else {
            fs::create_dir_all(&self.directory)?;
            let mut staged = tempfile::NamedTempFile::new_in(&self.directory)?;
            serde_json::to_writer(&mut staged, machines)?;
            staged.flush()?;
            staged.persist(path)?;
        }
        self.dirty = false;
        Ok(())
    }
}

fn load(directory: &Path) -> io::Result<Machines> {
    let path = directory.join(FILE);
    match path.symlink_metadata() {
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Machines::new()),
        Err(error) => return Err(error),
        Ok(info) if !info.is_file() => {
            return Err(io::Error::other("Expected a bot preferences file"));
        }
        Ok(_) => {}
    }
    let data = fs::read(path)?;
    let machines: BTreeMap<String, serde_json::Value> = serde_json::from_slice(&data)?;
    Ok(machines
        .into_iter()
        .filter_map(|(id, value)| serde_json::from_value(value).ok().map(|prefs| (id, prefs)))
        .collect())
}

#[cfg(test)]
mod tests;
