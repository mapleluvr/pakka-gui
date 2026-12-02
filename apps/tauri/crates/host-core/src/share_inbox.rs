use serde::Serialize;
use std::collections::VecDeque;
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SharedCaptureItem {
    pub id: String,
    pub received_at_ms: u64,
    pub title: Option<String>,
    pub text: Option<String>,
    pub url: Option<String>,
    pub target_hint: Option<String>,
}
#[derive(Default)]
pub struct ShareInbox(VecDeque<SharedCaptureItem>);
impl ShareInbox {
    pub fn push(&mut self, item: SharedCaptureItem) {
        if self.0.iter().any(|i| i.id == item.id) {
            return;
        }
        if self.0.len() == 32 {
            self.0.pop_front();
        }
        self.0.push_back(item)
    }
    /// Snapshot in delivery order. An item remains pending until acknowledged.
    pub fn drain(&self) -> Vec<SharedCaptureItem> {
        self.0.iter().cloned().collect()
    }
    pub fn ack_share_item(&mut self, id: &str) {
        self.0.retain(|i| i.id != id)
    }
}
