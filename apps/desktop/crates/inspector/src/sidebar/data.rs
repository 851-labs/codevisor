use desktop_core::navigation::Machine;
use serde::Deserialize;

#[derive(Default)]
pub(super) struct WorkspaceData {
    pub catalog: Catalog,
    pub projects: Vec<Project>,
    pub sessions: Vec<Session>,
    pub machine: Option<Machine>,
    pub git: Option<Git>,
    pub size: Option<u64>,
    pub changes: Changes,
    pub mirrors: Vec<Mirror>,
    pub tasks: Vec<Background>,
    pub commands: Vec<Command>,
    pub jobs: Vec<Job>,
    pub usage: Option<Usage>,
    pub limits: Option<Limits>,
    pub context: Option<SessionContext>,
    pub stats: Option<Stats>,
    pub latency: Option<f64>,
}

#[derive(Deserialize, Default)]
pub struct Catalog {
    pub workspaces: Vec<Workspace>,
    pub checkouts: Vec<Checkout>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Workspace {
    pub id: String,
    pub project_id: String,
    pub default_checkout_id: Option<String>,
    pub name: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Checkout {
    pub id: String,
    pub path: String,
    pub worktree_name: Option<String>,
}

#[derive(Deserialize)]
pub struct Project {
    pub id: String,
    pub name: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    pub id: String,
    pub project_id: String,
    pub worktree_name: Option<String>,
    pub harness_id: String,
    pub usage: Option<Usage>,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Git {
    pub branch: Option<String>,
    pub detached_head: Option<String>,
    pub pull_request: Option<PullRequest>,
}

impl Git {
    pub fn head(&self) -> Option<&str> {
        self.branch.as_deref().or(self.detached_head.as_deref())
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PullRequest {
    pub number: u64,
    pub title: String,
    pub url: String,
    pub state: String,
    pub checks: String,
    pub is_draft: bool,
}

#[derive(Deserialize)]
pub struct Size {
    pub bytes: Option<u64>,
}

#[derive(Deserialize, Default)]
pub struct Changes {
    pub files: Vec<Change>,
    pub truncated: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Change {
    pub path: String,
    pub status: Option<String>,
    pub added: u64,
    pub removed: u64,
    pub session_id: Option<String>,
}

#[derive(Deserialize)]
pub struct Items<T> {
    pub items: Vec<T>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Target {
    pub machine_id: String,
    pub name: String,
}

#[derive(Deserialize)]
pub struct Mirror {
    pub machine: Target,
    pub state: String,
    pub path: Option<String>,
    pub error: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Transcript {
    #[serde(default)]
    pub background_tasks: Vec<Background>,
}

impl Transcript {
    pub fn tasks(mut self, runner: bool) -> Vec<Background> {
        if runner {
            for task in &mut self.background_tasks {
                task.has_output = None;
                task.can_stop = None;
            }
        }
        self.background_tasks
    }
}

#[derive(Deserialize)]
pub struct HarnessTranscript {
    pub usage: Option<Usage>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Background {
    pub id: String,
    pub task_type: Option<String>,
    pub started_at: Option<String>,
    pub tool_use_id: Option<String>,
    pub description: String,
    pub status: String,
    pub command: Option<String>,
    pub has_output: Option<bool>,
    pub can_stop: Option<bool>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Command {
    pub task_id: String,
    pub started_at: Option<String>,
    pub machine: Target,
    pub description: String,
    pub command: String,
}

#[derive(Deserialize)]
pub struct Lines {
    pub lines: Vec<String>,
}

#[derive(Deserialize)]
pub struct Jobs {
    pub jobs: Vec<Job>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Job {
    pub job_id: String,
    pub description: String,
    pub state: String,
    pub elapsed_ms: f64,
    pub running: Vec<String>,
    pub logs: Vec<String>,
    pub output_path: String,
    pub progress: Option<String>,
    pub error: Option<String>,
    pub result: Option<serde_json::Value>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Usage {
    pub used: Option<f64>,
    pub size: Option<f64>,
    pub total_tokens: Option<f64>,
    pub input_tokens: Option<f64>,
    pub output_tokens: Option<f64>,
    pub cached_input_tokens: Option<f64>,
    pub reasoning_output_tokens: Option<f64>,
    pub cost_amount: Option<f64>,
    pub cost_currency: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Limits {
    pub state: String,
    pub windows: Vec<Period>,
    pub plan: Option<String>,
    pub account_label: Option<String>,
    pub account_email: Option<String>,
    pub credits: Option<Credits>,
    pub detail: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Period {
    pub label: String,
    pub used_percent: f64,
    pub resets_at: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionContext {
    pub model: Option<String>,
    pub total_tokens: f64,
    pub max_tokens: f64,
    pub categories: Vec<Category>,
    pub mcp_tools: Vec<ContextTool>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Category {
    pub name: String,
    pub tokens: f64,
    #[serde(default)]
    pub is_deferred: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContextTool {
    pub name: String,
    pub server_name: String,
    pub tokens: f64,
    pub is_loaded: Option<bool>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Stats {
    pub uptime_seconds: f64,
    pub cpu: Processor,
    pub gpu: Option<Processor>,
    pub memory: Storage,
    pub disk: Option<Storage>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Processor {
    pub model: Option<String>,
    pub cores: Option<u64>,
    pub used_percent: Option<f64>,
    pub history: Vec<Sample>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Sample {
    pub used_percent: f64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Storage {
    pub used_bytes: u64,
    pub total_bytes: u64,
}

impl WorkspaceData {
    pub fn session(&self, id: Option<&str>) -> Option<&Session> {
        let id = id?;
        self.sessions.iter().find(|s| s.id.eq_ignore_ascii_case(id))
    }
    pub fn usage(&self, id: Option<&str>) -> Option<&Usage> {
        self.usage
            .as_ref()
            .or_else(|| self.session(id)?.usage.as_ref())
    }
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Credits {
    pub has_credits: bool,
    pub unlimited: bool,
    pub balance: Option<String>,
}
