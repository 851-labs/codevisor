use crate::{
    Access, Answer, Choice, FirstRunStatus, LoginChoice, SeenQuestions, Step,
    api::{Folder, Found, Login, State},
    progress::{Phase, Progress, Row},
};
use desktop_core::{Client, ConnectionId};
use std::collections::{HashMap, HashSet};
use std::time::Duration;

pub struct Setup {
    pub(crate) connection: ConnectionId,
    pub(crate) machine: String,
    pub(crate) models: Step,
    local: bool,
    status: FirstRunStatus,
    settled: HashSet<String>,
    login_answered: bool,
    questions_only: bool,
    pub(crate) submission: Submission,
    progress: Progress,
}

#[derive(PartialEq, Eq, Debug)]
pub(crate) enum Completion {
    Stale,
    Updated,
    SignIn,
}

pub(crate) enum Submission {
    Idle,
    WaitingForGit,
    Sending {
        answer: Answer,
        when_sent: SeenQuestions,
    },
    WaitingForFolder(Access),
    SigningIn,
    Error {
        choice: Choice,
        message: String,
    },
}

#[derive(PartialEq, Eq)]
pub(crate) enum Question<'a> {
    Folder(&'a Folder),
    ClaudeCode(&'a Login),
}

impl Setup {
    pub fn new(
        client: &Client,
        machine: impl Into<String>,
        mut status: FirstRunStatus,
        models: Step,
    ) -> Self {
        let local = !client.is_remote();
        if !local {
            status.clear_questions();
        }
        let questions_only = !status.is_new_install() && status.has_questions();
        Self {
            connection: client.connection_id(),
            machine: machine.into(),
            models,
            local,
            status,
            settled: HashSet::new(),
            login_answered: false,
            questions_only,
            submission: Submission::Idle,
            progress: Progress::default(),
        }
    }

    pub fn if_needed(
        client: &Client,
        machine: impl Into<String>,
        status: FirstRunStatus,
        models: Step,
    ) -> Option<Self> {
        let setup = Self::new(client, machine, status, models);
        (setup.status.is_new_install() || setup.status.has_questions()).then_some(setup)
    }

    pub fn questions_only(mut self) -> Self {
        self.questions_only = true;
        self
    }

    pub fn waiting_for_git(
        client: &Client,
        machine: impl Into<String>,
        status: FirstRunStatus,
        models: Step,
    ) -> Self {
        let mut setup = Self::new(client, machine, status, models);
        if setup.local && setup.status.is_new_install() {
            setup.submission = Submission::WaitingForGit;
        }
        setup
    }

    pub(crate) fn git_required(&self) -> bool {
        matches!(self.submission, Submission::WaitingForGit)
    }

    pub fn existing(
        client: &Client,
        machine: impl Into<String>,
        harnesses: Vec<String>,
        projects: Vec<String>,
        models: Step,
    ) -> Self {
        let names = |items: Vec<String>| items.into_iter().map(|name| Found { name }).collect();
        let status = FirstRunStatus {
            state: State::Done,
            harnesses: Some(names(harnesses)),
            projects: names(projects),
            folders: Vec::new(),
            claude_code_login: None,
        };
        let mut setup = Self::new(client, machine, status, models);
        setup.advance(Duration::ZERO, true);
        setup
    }

    pub(crate) fn question(&self) -> Option<Question<'_>> {
        self.status.question(&self.submission)
    }

    pub(crate) fn position(&self) -> (usize, usize) {
        let answered = self.settled.len();
        (answered + 1, answered + self.status.folders.len())
    }

    pub(crate) fn busy(&self) -> bool {
        matches!(
            self.submission,
            Submission::WaitingForGit
                | Submission::Sending { .. }
                | Submission::WaitingForFolder(_)
                | Submission::SigningIn
        )
    }

    pub(crate) fn finished_questions(&self) -> bool {
        self.questions_only && !self.busy() && !self.status.has_questions()
    }

    pub(crate) fn answer(&mut self, choice: Choice, sequence: u64) -> Option<Answer> {
        if self.busy() || !self.question()?.accepts(&choice) {
            return None;
        }
        let answer = Answer {
            connection: self.connection,
            choice,
            sequence,
        };
        self.submission = Submission::Sending {
            answer: answer.clone(),
            when_sent: SeenQuestions::from(&self.status),
        };
        Some(answer)
    }

    pub(crate) fn finish(
        &mut self,
        answer: &Answer,
        result: Result<FirstRunStatus, String>,
    ) -> Completion {
        let Submission::Sending {
            answer: current,
            when_sent,
        } = &self.submission
        else {
            return Completion::Stale;
        };
        if current != answer {
            return Completion::Stale;
        }
        let mut status = match result {
            Err(message) => {
                self.submission = Submission::Error {
                    choice: answer.choice.clone(),
                    message,
                };
                return Completion::Updated;
            }
            Ok(status) => status,
        };
        when_sent.keep_late_questions(&self.status, &mut status);
        match answer.choice {
            Choice::Folder { access, .. } => self.submission = Submission::WaitingForFolder(access),
            Choice::ClaudeCode(_) => {
                self.submission = Submission::Idle;
                self.login_answered = true;
                self.status.claude_code_login = None;
            }
        }
        self.update(status);
        if answer.choice == Choice::ClaudeCode(LoginChoice::SignIn) {
            self.submission = Submission::SigningIn;
            return Completion::SignIn;
        }
        Completion::Updated
    }

    pub(crate) fn finish_sign_in(&mut self, models: Step) -> bool {
        if !matches!(self.submission, Submission::SigningIn) {
            return false;
        }
        self.models = models;
        self.submission = Submission::Idle;
        true
    }

    pub(crate) fn skip_failed_folder(&mut self) -> bool {
        let Submission::Error {
            choice: Choice::Folder { id, .. },
            ..
        } = &self.submission
        else {
            return false;
        };
        self.settled.insert(id.clone());
        self.status.folders.retain(|folder| &folder.id != id);
        self.submission = Submission::Idle;
        true
    }

    pub(crate) fn update(&mut self, mut next: FirstRunStatus) -> bool {
        if next.is_running() && !self.status.is_running() {
            return false;
        }
        next.keep_discoveries(&mut self.status);
        if !self.local {
            next.clear_questions();
        }
        self.reconcile_folders(&mut next);
        if self.login_answered {
            next.claude_code_login = None;
        } else if self.submission.sending_login() && next.claude_code_login.is_none() {
            next.claude_code_login = self.status.claude_code_login.clone();
        }
        let changed = self.question() != next.question(&self.submission);
        if changed && !self.still_answering_folder(&next) {
            self.submission = Submission::Idle;
        }
        self.status = next;
        changed
    }

    fn still_answering_folder(&self, next: &FirstRunStatus) -> bool {
        self.submission.answering_folder()
            && self
                .status
                .folders
                .first()
                .zip(next.folders.first())
                .is_some_and(|(old, new)| old.id == new.id && old.path == new.path)
    }

    fn reconcile_folders(&mut self, next: &mut FirstRunStatus) {
        next.folders
            .retain(|folder| !self.settled.contains(&folder.id));
        let old = &self.status.folders;
        if let Some(current) = old.first()
            && self.submission.answering_folder()
            && !next.folders.iter().any(|folder| folder.id == current.id)
        {
            self.settled.insert(current.id.clone());
        }
        let positions: HashMap<_, _> = old
            .iter()
            .enumerate()
            .map(|(position, folder)| (folder.id.as_str(), position))
            .collect();
        next.folders.sort_by_key(|folder| {
            positions
                .get(folder.id.as_str())
                .copied()
                .unwrap_or(usize::MAX)
        });
    }

    pub(crate) fn advance(&mut self, now: Duration, reduce_motion: bool) -> Option<Duration> {
        if self.busy() || self.status.has_questions() {
            return self.progress.pause(
                now,
                matches!(self.submission, Submission::WaitingForFolder(_)),
            );
        }
        self.progress
            .advance(now, &self.status, self.models, reduce_motion)
    }

    pub(crate) fn rows(&self) -> [Row<'_>; 3] {
        self.progress.rows(&self.status, self.models)
    }

    pub(crate) fn phase(&self) -> Phase {
        self.progress.phase()
    }

    pub(crate) fn ready(&self) -> bool {
        !self.busy() && !self.status.has_questions() && self.rows().iter().all(Row::complete)
    }
}

impl Submission {
    fn sending(&self) -> Option<&Choice> {
        match self {
            Self::Sending { answer, .. } => Some(answer.choice()),
            _ => None,
        }
    }

    fn sending_login(&self) -> bool {
        matches!(self.sending(), Some(Choice::ClaudeCode(_)))
    }

    fn answering_folder(&self) -> bool {
        matches!(self, Self::WaitingForFolder(_))
            || matches!(self.sending(), Some(Choice::Folder { .. }))
    }

    fn keep_login_visible(&self) -> bool {
        self.sending_login()
            || matches!(
                self,
                Self::Error {
                    choice: Choice::ClaudeCode(_),
                    ..
                }
            )
    }
}

impl FirstRunStatus {
    fn keep_discoveries(&mut self, previous: &mut Self) {
        if self.harnesses.as_ref().map(Vec::len) < previous.harnesses.as_ref().map(Vec::len) {
            self.harnesses = previous.harnesses.take();
        }
        if self.projects.len() < previous.projects.len() {
            self.projects = std::mem::take(&mut previous.projects);
        }
    }

    fn question(&self, submission: &Submission) -> Option<Question<'_>> {
        if matches!(
            submission,
            Submission::WaitingForGit | Submission::SigningIn
        ) {
            return None;
        }
        if let Some(login) = &self.claude_code_login
            && submission.keep_login_visible()
        {
            return Some(Question::ClaudeCode(login));
        }
        if let Some(folder) = self.folders.first() {
            return Some(Question::Folder(folder));
        }
        self.claude_code_login.as_ref().map(Question::ClaudeCode)
    }

    fn clear_questions(&mut self) {
        self.folders.clear();
        self.claude_code_login = None;
    }
}

impl Question<'_> {
    pub(crate) fn decline(&self) -> Choice {
        match self {
            Self::Folder(folder) => Choice::Folder {
                id: folder.id.clone(),
                access: Access::Decline,
            },
            Self::ClaudeCode(_) => Choice::ClaudeCode(LoginChoice::NotNow),
        }
    }

    fn accepts(&self, choice: &Choice) -> bool {
        match (self, choice) {
            (Self::Folder(folder), Choice::Folder { id, access }) => {
                &folder.id == id && (*access == Access::Decline || folder.can_allow())
            }
            (Self::ClaudeCode(_), Choice::ClaudeCode(_)) => true,
            _ => false,
        }
    }
}
