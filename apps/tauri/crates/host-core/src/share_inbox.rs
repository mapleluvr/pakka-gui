use serde::Serialize;
use std::collections::VecDeque;
use url::Url;
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SharedCaptureItem {
    pub id: String,
    pub received_at: u64,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub files: Vec<String>,
    pub title: Option<String>,
    pub text: Option<String>,
    pub url: Option<String>,
    pub target_hint: Option<String>,
}
impl SharedCaptureItem {
    pub fn from_share_uri(uri: &Url, id: String, received_at: u64) -> Option<Self> {
        if uri.scheme() != "pakka"
            || uri.host_str() != Some("share")
            || uri.as_str().len() > 16384
            || uri.fragment().is_some()
        {
            return None;
        }
        let mut item = Self {
            id,
            received_at,
            title: None,
            text: None,
            url: None,
            files: vec![],
            target_hint: None,
        };
        for (key, value) in uri.query_pairs() {
            match key.as_ref() {
                "file" => {
                    let file = Url::parse(&value).ok()?;
                    if file.scheme() != "content" || !file.has_host() || item.files.len() >= 32 {
                        return None;
                    }
                    item.files.push(value.into_owned());
                }
                "url"
                    if Url::parse(&value).is_ok_and(|u| {
                        matches!(u.scheme(), "http" | "https")
                            && u.username().is_empty()
                            && u.password().is_none()
                    }) =>
                {
                    item.url = Some(value.into_owned())
                }
                "title" => item.title = Some(value.into_owned()),
                "text" => item.text = Some(value.into_owned()),
                "targetHint" => item.target_hint = Some(value.into_owned()),
                _ => (),
            }
        }
        (item.text.is_some() || item.url.is_some() || !item.files.is_empty()).then_some(item)
    }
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
