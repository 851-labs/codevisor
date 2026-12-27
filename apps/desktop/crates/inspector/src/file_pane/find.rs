use super::*;

#[derive(Debug, PartialEq)]
enum Target<F, T> {
    Document(F),
    Files(T),
}

impl FilePane {
    pub fn can_find(&self, cx: &App) -> bool {
        self.find_target(cx).is_some()
    }

    pub fn find(&self, window: &mut Window, cx: &mut App) {
        match self.find_target(cx) {
            Some(Target::Document(source)) => {
                source.update(cx, |source, cx| source.find(false, window, cx));
            }
            Some(Target::Files(tree)) => {
                tree.update(cx, |tree, cx| tree.focus_search(window, cx));
            }
            None => {}
        }
    }

    fn find_target(&self, cx: &App) -> Option<Target<&Entity<Source>, &Entity<Tree>>> {
        let file = match &self.content {
            Content::File(source) if source.read(cx).can_find(cx) => Some(source),
            _ => None,
        };
        Target::choose(file, self.visible_tree())
    }
}

impl<F, T> Target<F, T> {
    fn choose(file: Option<F>, tree: Option<T>) -> Option<Self> {
        file.map(Self::Document).or_else(|| tree.map(Self::Files))
    }
}

#[cfg(test)]
mod tests {
    use super::Target;

    #[test]
    fn explicit_find_prefers_text_and_falls_back_to_a_visible_tree() {
        let file = Some("main.rs");
        let tree = Some("src/");
        assert_eq!(
            Target::choose(file, tree),
            Some(Target::Document("main.rs"))
        );
        assert_eq!(
            Target::choose(file, None::<&str>),
            Some(Target::Document("main.rs"))
        );
        assert_eq!(
            Target::choose(None::<&str>, tree),
            Some(Target::Files("src/"))
        );
        assert_eq!(Target::<&str, &str>::choose(None, None), None);
    }
}
