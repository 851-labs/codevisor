use super::{
    Group, HashMap, HashSet, MainGroups, Offer, Preferences, Saved, Sections, Source, Uuid,
};

pub(super) struct Memberships<'a> {
    sections: &'a Sections,
    by_id: HashMap<Uuid, usize>,
    ambiguous: HashSet<String>,
}

impl<'a> Memberships<'a> {
    pub fn new(sections: &'a Sections, sources: &[Source<'_>], saved: &[&Offer]) -> Self {
        let by_id = sections
            .items
            .iter()
            .enumerate()
            .map(|(index, s)| (s.id, index))
            .collect();
        let mut ambiguous = HashSet::new();
        if !sections.items.is_empty() && sources.len() + saved.len() > 1 {
            let live = sources.iter().flat_map(|source| {
                source
                    .nav
                    .workspaces
                    .iter()
                    .map(move |ws| (&source.machine.id, &ws.id))
            });
            let cached = saved.iter().flat_map(|offer| {
                let server = &offer.owner().server;
                offer.rows().iter().map(move |row| (server, &row.id))
            });
            let mut owners = HashMap::new();
            for (server, id) in live.chain(cached) {
                if owners
                    .insert(id.to_ascii_lowercase(), server)
                    .is_some_and(|other| other != server)
                {
                    ambiguous.insert(id.to_ascii_lowercase());
                }
            }
        }
        Self {
            sections,
            by_id,
            ambiguous,
        }
    }

    pub fn section(&self, id: &str) -> Option<usize> {
        let section = self.sections.membership(id)?;
        if self.ambiguous.contains(&id.to_ascii_lowercase()) {
            return None;
        }
        self.by_id.get(&section).copied()
    }
}

impl<'a> MainGroups<'a> {
    pub(super) fn place_saved(
        &mut self,
        offer: &'a Offer,
        prefs: &Preferences,
        memberships: &Memberships,
        pinned: &mut Group<'a>,
        custom: &mut [Group<'a>],
    ) {
        let state = prefs.servers.get(&offer.owner().state_key());
        let projects = if self.grouping == crate::profile::Grouping::Project {
            offer.repositories(&prefs.shared_projects)
        } else {
            HashMap::new()
        };
        for request in offer.requests() {
            let row = request.row();
            let group = if state.is_some_and(|s| s.pinned.contains(&row.id)) {
                &mut *pinned
            } else if let Some(i) = memberships.section(&row.id) {
                &mut custom[i]
            } else {
                self.saved_group(offer, row, projects.get(row.project.as_str()).copied())
            };
            group.saved.push(Saved { offer, request });
        }
    }
}
