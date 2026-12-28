use gpui::{
    Div, Role, Stateful,
    accesskit::{Live, Node},
    prelude::*,
};

pub fn result_count(count: usize) -> String {
    if count == 1 {
        "1 result".into()
    } else {
        format!("{count} results")
    }
}

pub fn announce(view: Stateful<Div>, key: &'static str, message: String) -> Stateful<Div> {
    view.a11y_synthetic_children(move |builder| {
        let id = builder.synthetic_node_id(key);
        let mut status = Node::new(Role::Status);
        status.set_label(message);
        status.set_live(Live::Polite);
        status.set_live_atomic();
        builder.push_child(id, status);
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn picker_counts_read_naturally_for_empty_and_filtered_lists() {
        assert_eq!(result_count(0), "0 results");
        assert_eq!(result_count(1), "1 result");
        assert_eq!(result_count(21), "21 results");
    }
}
