use crate::wifi_keyboard::{Mode, PressedKey};

pub const PAGE_SIZE: usize = 4;
const MAX_NETWORKS: usize = 32;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[repr(u8)]
pub enum Security {
    Open,
    Wpa2,
    Wpa3,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Network {
    pub name: String,
    pub security: Security,
}

// No Debug implementation: credentials must never appear in diagnostics.
#[derive(Clone, Eq, PartialEq)]
pub struct Credentials {
    pub network: Network,
    pub password: String,
}

impl Credentials {
    pub fn valid_password(security: Security, password: &str) -> bool {
        match security {
            Security::Open => password.is_empty(),
            Security::Wpa2 | Security::Wpa3 => {
                password.bytes().all(|byte| (32..=126).contains(&byte))
                    && ((8..=63).contains(&password.len())
                        || (security == Security::Wpa2
                            && password.len() == 64
                            && password.bytes().all(|byte| byte.is_ascii_hexdigit())))
            }
        }
    }

    pub fn encode(&self) -> Vec<u8> {
        let name = self.network.name.as_bytes();
        let mut result = vec![self.network.security as u8, name.len() as u8];
        result.extend_from_slice(name);
        result.extend_from_slice(self.password.as_bytes());
        result
    }

    pub fn decode(bytes: &[u8]) -> Option<Self> {
        let (&security, rest) = bytes.split_first()?;
        let security = match security {
            0 => Security::Open,
            1 => Security::Wpa2,
            2 => Security::Wpa3,
            _ => return None,
        };
        let (&len, data) = rest.split_first()?;
        if !(1..=32).contains(&len) {
            return None;
        }
        let (name, password) = data.split_at_checked(usize::from(len))?;
        let name = std::str::from_utf8(name).ok()?.to_owned();
        let password = std::str::from_utf8(password).ok()?.to_owned();
        Self::valid_password(security, &password).then_some(Self {
            network: Network { name, security },
            password,
        })
    }
}

#[derive(Clone, Default)]
pub enum Scan {
    #[default]
    Idle,
    Searching(u32),
    Found(Vec<Network>),
    Failed,
}

#[derive(Clone, Copy, Default, Eq, PartialEq)]
pub enum Setup {
    #[default]
    Password,
    Connecting,
    Failed,
}

// Only what the display needs. A password is masked here unless explicitly revealed.
pub struct WifiView {
    pub enabled: bool,
    pub scan: Scan,
    pub page: usize,
    pub revision: u32,
    pub connected: Option<Network>,
    pub saved: Option<Network>,
    pub connecting: bool,
    pub selected: Option<Network>,
    pub setup: Setup,
    pub mode: Mode,
    pub shown_password: String,
    pub revealed: bool,
    pub can_connect: bool,
    pub pressed_key: Option<PressedKey>,
}

impl WifiView {
    pub fn page(&self) -> (usize, usize, &[Network]) {
        let Scan::Found(networks) = &self.scan else {
            return (0, 0, &[]);
        };
        let start = self.page * PAGE_SIZE;
        (
            self.page,
            networks.len().div_ceil(PAGE_SIZE),
            &networks[start..(start + PAGE_SIZE).min(networks.len())],
        )
    }
}

#[derive(Clone)]
pub struct Attempt {
    pub id: u32,
    pub manual: bool,
    pub credentials: Credentials,
}

pub struct Wifi {
    enabled: bool,
    scan: Scan,
    page: usize,
    revision: u32,
    connected: Option<Network>,
    saved: Option<Credentials>,
    attempt: Option<Attempt>,
    selected: Option<Network>,
    setup: Setup,
    mode: Mode,
    password: String,
    revealed: bool,
    pressed_key: Option<PressedKey>,
}

impl Default for Wifi {
    fn default() -> Self {
        Self::new(true)
    }
}

impl Wifi {
    pub fn new(enabled: bool) -> Self {
        Self {
            enabled,
            scan: Scan::Idle,
            page: 0,
            revision: 0,
            connected: None,
            saved: None,
            attempt: None,
            selected: None,
            setup: Setup::Password,
            mode: Mode::Lower,
            password: String::new(),
            revealed: false,
            pressed_key: None,
        }
    }

    pub fn enabled(&self) -> bool {
        self.enabled
    }

    pub fn is_connected(&self) -> bool {
        self.connected.is_some()
    }

    pub fn has_saved(&self) -> bool {
        self.saved.is_some()
    }

    pub fn revision(&self) -> u32 {
        self.revision
    }

    pub fn view(&self) -> WifiView {
        let shown = if self.revealed {
            self.password.clone()
        } else {
            "*".repeat(self.password.len())
        };
        WifiView {
            enabled: self.enabled,
            scan: self.scan.clone(),
            page: self.page,
            revision: self.revision,
            connected: self.connected.clone(),
            saved: self
                .saved
                .as_ref()
                .map(|credentials| credentials.network.clone()),
            connecting: self.attempt.is_some(),
            selected: self.selected.clone(),
            setup: self.setup,
            mode: self.mode,
            shown_password: shown,
            revealed: self.revealed,
            pressed_key: self.pressed_key,
            can_connect: self.selected.as_ref().is_some_and(|network| {
                Credentials::valid_password(network.security, &self.password)
            }),
        }
    }

    pub(crate) fn set_pressed_key(&mut self, key: Option<PressedKey>) {
        if self.pressed_key != key {
            self.pressed_key = key;
            self.changed();
        }
    }

    pub fn request(&self) -> Option<u32> {
        match self.scan {
            Scan::Searching(id) => Some(id),
            _ => None,
        }
    }

    pub fn attempt(&self) -> Option<&Attempt> {
        self.attempt.as_ref()
    }

    pub fn restore(&mut self, saved: Option<Credentials>) {
        self.saved = saved;
        self.reconnect();
    }

    pub fn reconnect(&mut self) {
        if self.enabled
            && self.connected.is_none()
            && self.selected.is_none()
            && self.attempt.is_none()
            && let Some(saved) = self.saved.clone()
        {
            self.start(saved, false);
        }
    }

    pub fn disconnected(&mut self) {
        if self.connected.take().is_some() {
            self.changed();
            self.reconnect();
        }
    }

    pub fn finish(&mut self, id: u32, success: bool) -> Option<Attempt> {
        if self.attempt.as_ref()?.id != id {
            return None;
        }
        let attempt = self.attempt.take()?;
        if success {
            self.connected = Some(attempt.credentials.network.clone());
            if attempt.manual {
                self.saved = Some(attempt.credentials.clone());
                self.leave_setup();
            }
        } else if attempt.manual {
            self.setup = Setup::Failed;
        }
        self.changed();
        Some(attempt)
    }

    pub(crate) fn toggle(&mut self) {
        self.enabled = !self.enabled;
        self.leave();
        self.leave_setup();
        if self.enabled {
            self.reconnect();
        } else {
            self.connected = None;
            self.attempt = None;
        }
    }

    pub(crate) fn begin_scan(&mut self) {
        if self.enabled && self.request().is_none() {
            self.changed();
            self.scan = Scan::Searching(self.revision);
            self.page = 0;
        }
    }

    pub(crate) fn leave(&mut self) {
        self.scan = Scan::Idle;
        self.page = 0;
        self.changed();
    }

    pub(crate) fn scroll(&mut self, forward: bool) {
        let Scan::Found(networks) = &self.scan else {
            return;
        };
        let count = networks.len().div_ceil(PAGE_SIZE);
        let next = if forward {
            (self.page + 1).min(count.saturating_sub(1))
        } else {
            self.page.saturating_sub(1)
        };
        if next != self.page {
            self.page = next;
            self.changed();
        }
    }

    pub fn complete(&mut self, request: u32, result: Result<Vec<Network>, ()>) -> bool {
        if self.request() != Some(request) {
            return false;
        }
        self.scan = match result {
            Ok(networks) => {
                let mut unique = Vec::new();
                for network in networks {
                    if !network.name.is_empty() && !unique.contains(&network) {
                        unique.push(network);
                        if unique.len() == MAX_NETWORKS {
                            break;
                        }
                    }
                }
                Scan::Found(unique)
            }
            Err(()) => Scan::Failed,
        };
        self.changed();
        true
    }

    pub(crate) fn choose(&mut self, row: usize) -> bool {
        let Scan::Found(networks) = &self.scan else {
            return false;
        };
        let Some(network) = networks.get(self.page * PAGE_SIZE + row).cloned() else {
            return false;
        };
        self.password.clear();
        self.mode = Mode::Lower;
        self.revealed = false;
        self.setup = Setup::Password;
        self.selected = Some(network.clone());
        if network.security == Security::Open {
            self.start(
                Credentials {
                    network,
                    password: String::new(),
                },
                true,
            );
        } else if let Some(saved) = self
            .saved
            .as_ref()
            .filter(|saved| saved.network == network)
            .cloned()
        {
            self.start(saved, true);
        }
        self.changed();
        true
    }

    pub(crate) fn setup(&self) -> Setup {
        self.setup
    }

    pub(crate) fn mode(&self) -> Mode {
        self.mode
    }

    pub(crate) fn change_mode(&mut self, mode: Mode) {
        self.mode = mode;
        self.changed();
    }

    pub(crate) fn type_character(&mut self, c: char) {
        if self.password.len() < 64 {
            self.password.push(c);
            self.changed();
        }
    }

    pub(crate) fn delete_character(&mut self) {
        if self.password.pop().is_some() {
            self.changed();
        }
    }

    pub(crate) fn toggle_visibility(&mut self) {
        self.revealed = !self.revealed;
        self.changed();
    }

    pub(crate) fn submit(&mut self) {
        if let Some(network) = self.selected.clone()
            && Credentials::valid_password(network.security, &self.password)
        {
            self.start(
                Credentials {
                    network,
                    password: self.password.clone(),
                },
                true,
            );
        }
    }

    pub(crate) fn retry(&mut self) {
        if self
            .selected
            .as_ref()
            .is_some_and(|network| network.security == Security::Open)
        {
            self.submit();
        } else {
            self.setup = Setup::Password;
            self.changed();
        }
    }

    pub(crate) fn leave_setup(&mut self) {
        if self.attempt.as_ref().is_some_and(|attempt| attempt.manual) {
            self.attempt = None;
        }
        self.selected = None;
        self.password.clear();
        self.revealed = false;
        self.setup = Setup::Password;
        self.changed();
    }

    fn start(&mut self, credentials: Credentials, manual: bool) {
        self.changed();
        self.connected = None;
        if manual {
            self.setup = Setup::Connecting;
            self.revealed = false;
        }
        self.attempt = Some(Attempt {
            id: self.revision,
            manual,
            credentials,
        });
    }

    fn changed(&mut self) {
        self.revision = self.revision.wrapping_add(1);
    }
}
