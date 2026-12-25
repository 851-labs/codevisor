use serde_json::json;

#[derive(Default)]
pub struct Find {
    pub visible: bool,
    pub query: String,
    result: Option<[usize; 2]>,
    revision: u64,
}

impl Find {
    pub fn request(&mut self, step: i8) -> (u64, String) {
        self.revision += 1;
        if step == 0 {
            self.result = None;
        }
        let query = if self.visible {
            self.query.as_str()
        } else {
            ""
        };
        let script = format!("({})({}, {step})", include_str!("find.js"), json!(query));
        (self.revision, script)
    }

    pub fn accept(&mut self, revision: u64, [current, count]: [usize; 2]) -> bool {
        if revision != self.revision
            || !self.visible
            || current > count
            || (current == 0 && count != 0)
        {
            return false;
        }
        self.result = Some([current, count]);
        true
    }

    pub fn status(&self) -> Option<String> {
        if self.query.is_empty() {
            return None;
        }
        let [current, count] = self.result?;
        Some(if count == 0 {
            "No results".to_owned()
        } else {
            format!("{current} of {count}")
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn late_results_cannot_change_the_count_after_a_new_query_or_dismissal() {
        let mut find = Find {
            visible: true,
            query: "old".into(),
            ..Find::default()
        };
        let (old, _) = find.request(0);
        find.query = "current".into();
        let (current, _) = find.request(0);
        assert_eq!(find.status(), None);
        assert!(find.accept(current, [2, 8]));
        assert!(!find.accept(old, [1, 2]));
        assert_eq!(find.status().as_deref(), Some("2 of 8"));
        find.visible = false;
        find.request(0);
        assert!(!find.accept(current, [3, 8]));
        find.visible = true;
        let (next, _) = find.request(0);
        assert!(find.accept(next, [0, 0]));
        assert_eq!(find.status().as_deref(), Some("No results"));
        assert_eq!(find.query, "current");
    }
}
