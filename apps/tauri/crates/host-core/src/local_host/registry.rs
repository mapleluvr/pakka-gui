use super::*;
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LocalHostEnvConfig {
    pub node_path: Option<String>,
    pub cli_entry_path: Option<String>,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalProfile {
    pub id: String,
    pub name: String,
    pub pakka_home: String,
    pub builtin: bool,
    #[serde(default)]
    pub hidden: bool,
}
#[derive(Clone, Serialize, Deserialize)]
struct RegistryData {
    version: u8,
    config: LocalHostEnvConfig,
    profiles: Vec<LocalProfile>,
}
pub struct LocalRegistry {
    path: PathBuf,
    data: RegistryData,
}
fn path_key(path: &str) -> String {
    let p = Path::new(path)
        .components()
        .collect::<PathBuf>()
        .to_string_lossy()
        .into_owned();
    if cfg!(windows) {
        p.to_lowercase()
    } else {
        p
    }
}
impl LocalRegistry {
    pub fn open(dir: PathBuf, seeds: Vec<LocalProfile>) -> Result<Self> {
        private_dir(&dir)?;
        let path = dir.join("local-host-v1.json");
        let existed = exists(&path);
        let data = if existed {
            let d: RegistryData = serde_json::from_slice(&bytes(&path, 1024 * 1024)?)
                .map_err(|_| HostError::InvalidInput)?;
            if d.version != 1 {
                return Err(HostError::InvalidInput);
            }
            d
        } else {
            let mut profiles: Vec<LocalProfile> = vec![];
            for p in seeds {
                if validate_path(Path::new(&p.pakka_home)).is_ok()
                    && !profiles
                        .iter()
                        .any(|q| path_key(&p.pakka_home) == path_key(&q.pakka_home))
                {
                    profiles.push(p);
                }
            }
            RegistryData {
                version: 1,
                config: Default::default(),
                profiles,
            }
        };
        let mut registry = Self { path, data };
        if !existed {
            registry.persist(registry.data.clone())?;
        }
        Ok(registry)
    }
    fn persist(&mut self, data: RegistryData) -> Result<()> {
        validate_path(&self.path)?;
        let f = tempfile::NamedTempFile::new_in(self.path.parent().ok_or(HostError::InvalidInput)?)
            .map_err(|_| HostError::InvalidInput)?;
        serde_json::to_writer(&f, &data).map_err(|_| HostError::InvalidInput)?;
        f.as_file()
            .sync_all()
            .map_err(|_| HostError::InvalidInput)?;
        f.persist(&self.path).map_err(|_| HostError::InvalidInput)?;
        self.data = data;
        Ok(())
    }
    pub fn profiles(&self) -> Vec<LocalProfile> {
        self.data
            .profiles
            .iter()
            .filter(|p| !p.hidden)
            .cloned()
            .collect()
    }
    pub fn profile(&self, id: &str) -> Result<LocalProfile> {
        self.profiles()
            .into_iter()
            .find(|p| p.id == id)
            .ok_or(HostError::InvalidInput)
    }
    pub fn config(&self) -> LocalHostEnvConfig {
        self.data.config.clone()
    }
    pub fn configure(&mut self, config: LocalHostEnvConfig) -> Result<()> {
        for path in [&config.node_path, &config.cli_entry_path]
            .into_iter()
            .flatten()
        {
            validate_path(Path::new(path))?;
        }
        let mut d = self.data.clone();
        d.config = config;
        self.persist(d)
    }
    pub fn save_profile(
        &mut self,
        id: Option<String>,
        name: String,
        pakka_home: String,
    ) -> Result<LocalProfile> {
        validate_path(Path::new(&pakka_home))?;
        if name.trim().is_empty() || name.len() > 256 || name.chars().any(char::is_control) {
            return Err(HostError::InvalidInput);
        }
        let mut d = self.data.clone();
        if d.profiles
            .iter()
            .any(|p| path_key(&p.pakka_home) == path_key(&pakka_home) && Some(&p.id) != id.as_ref())
        {
            return Err(HostError::InvalidInput);
        }
        let p = if let Some(id) = id {
            let p = d
                .profiles
                .iter_mut()
                .find(|p| p.id == id && !p.hidden)
                .ok_or(HostError::InvalidInput)?;
            if p.builtin && path_key(&p.pakka_home) != path_key(&pakka_home) {
                return Err(HostError::InvalidInput);
            }
            p.name = name;
            p.pakka_home = pakka_home;
            p.clone()
        } else {
            use sha2::{Digest, Sha256};
            let id = format!(
                "profile-{:x}",
                Sha256::digest(path_key(&pakka_home).as_bytes())
            );
            let p = LocalProfile {
                id,
                name,
                pakka_home,
                builtin: false,
                hidden: false,
            };
            d.profiles.push(p.clone());
            p
        };
        self.persist(d)?;
        Ok(p)
    }
    pub fn remove(&mut self, id: &str) -> Result<()> {
        let mut d = self.data.clone();
        let index = d
            .profiles
            .iter()
            .position(|p| p.id == id && !p.hidden)
            .ok_or(HostError::InvalidInput)?;
        if d.profiles[index].builtin {
            d.profiles[index].hidden = true;
        } else {
            d.profiles.remove(index);
        }
        self.persist(d)
    }
}
pub fn discover_profiles() -> Vec<LocalProfile> {
    let mut result = vec![];
    let mut seed = |id: &str, name: &str, path: PathBuf| {
        result.push(LocalProfile {
            id: id.into(),
            name: name.into(),
            pakka_home: path.to_string_lossy().into(),
            builtin: true,
            hidden: false,
        });
    };
    if let Some(home) = std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }) {
        seed(
            "builtin-default",
            "默认本机实例",
            PathBuf::from(home).join(".pakka"),
        );
    }
    if let Some(home) = std::env::var_os("PAKKA_HOME") {
        seed("builtin-env", "环境变量实例 (PAKKA_HOME)", home.into());
    }
    #[cfg(windows)]
    if let Some(dir) = std::env::var_os("LOCALAPPDATA") {
        let path = PathBuf::from(dir).join("Pakka/E2E");
        if ["launch.json", "active-release.json", "data"]
            .iter()
            .any(|n| exists(&path.join(n)))
        {
            seed("builtin-e2e", "Pakka 本机实例 (E2E)", path);
        }
    }
    result
}
