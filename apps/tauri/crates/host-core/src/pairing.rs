use crate::{
    error::{HostError::InvalidInput, Result},
    vault::Secret,
};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use std::collections::HashMap;
use url::Url;

pub fn origin(raw: &str) -> Result<String> {
    if raw.len() > 2048
        || raw
            .chars()
            .any(|c| c.is_control() || c.is_whitespace() || c == '\\')
    {
        return Err(InvalidInput);
    }
    let u = Url::parse(raw).map_err(|_| InvalidInput)?;
    if !matches!(u.scheme(), "http" | "https")
        || u.host().is_none()
        || !u.username().is_empty()
        || u.password().is_some()
        || u.query().is_some()
        || u.fragment().is_some()
        || u.path() != "/"
    {
        return Err(InvalidInput);
    }
    Ok(u.origin().ascii_serialization())
}
pub fn valid_fingerprint(fp: &str) -> bool {
    fp.strip_prefix("ed25519-sha256:").is_some_and(|hex| {
        hex.len() == 64
            && hex
                .bytes()
                .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
    })
}
pub fn token_chars(t: &str) -> bool {
    t.bytes()
        .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}
#[derive(Debug)]
pub struct Pairing {
    pub node_id: String,
    pub fingerprint: String,
    pub endpoints: Vec<String>,
    pub name: Option<String>,
    pub token: Secret,
}
impl Pairing {
    pub fn parse(raw: &str) -> Result<Self> {
        if raw.len() > 8192
            || !raw.starts_with("pakka://pair?")
            || raw.chars().any(|c| c.is_control() || c == '#')
        {
            return Err(InvalidInput);
        }
        let u = Url::parse(raw).map_err(|_| InvalidInput)?;
        let mut endpoints = Vec::new();
        let mut fields = HashMap::new();
        for (k, v) in u.query_pairs() {
            if k == "ep" {
                if endpoints.len() >= 8 {
                    return Err(InvalidInput);
                }
                let ep = origin(&v)?;
                if !endpoints.contains(&ep) {
                    endpoints.push(ep)
                }
            } else if !matches!(k.as_ref(), "v" | "node" | "fp" | "name" | "token")
                || fields.insert(k.into_owned(), v.into_owned()).is_some()
            {
                return Err(InvalidInput);
            }
        }
        let node_id = fields.remove("node").ok_or(InvalidInput)?;
        let fingerprint = fields.remove("fp").ok_or(InvalidInput)?;
        let token = fields.remove("token").ok_or(InvalidInput)?;
        let name = fields.remove("name");
        if fields.get("v").map(String::as_str) != Some("1")
            || endpoints.is_empty()
            || node_id
                .strip_prefix("node_")
                .and_then(|id| URL_SAFE_NO_PAD.decode(id).ok())
                .is_none_or(|b| b.len() != 16)
            || !valid_fingerprint(&fingerprint)
            || !(16..=256).contains(&token.len())
            || !token_chars(&token)
            || name.as_ref().is_some_and(|n| {
                n.len() > 256 || n.chars().any(|c| c.is_control() || c == '\u{fffd}')
            })
        {
            return Err(InvalidInput);
        }
        Ok(Self {
            node_id,
            fingerprint,
            endpoints,
            name,
            token: Secret::new(token),
        })
    }
}
