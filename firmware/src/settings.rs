use esp_idf_svc::nvs::{EspDefaultNvs, EspDefaultNvsPartition};
use esp_idf_svc::sys::EspError;
use rauna_app::levels::Levels;

const LEVELS_KEY: &str = "levels";
const WIFI_KEY: &str = "wifi-enabled";

pub fn open() -> Result<(EspDefaultNvs, Levels, bool), EspError> {
    let partition = EspDefaultNvsPartition::take_with(false)?;
    let nvs = EspDefaultNvs::new(partition, "rauna", true)?;
    let levels = nvs
        .get_u16(LEVELS_KEY)?
        .map(|packed| Levels::from_bytes(packed.to_le_bytes()))
        .unwrap_or_default();
    let wifi = nvs.get_u8(WIFI_KEY)?.unwrap_or(1) != 0;
    Ok((nvs, levels, wifi))
}

pub fn save(nvs: &EspDefaultNvs, levels: Levels) -> Result<(), EspError> {
    nvs.set_u16(LEVELS_KEY, u16::from_le_bytes(levels.to_bytes()))
}

pub fn save_wifi(nvs: &EspDefaultNvs, enabled: bool) -> Result<(), EspError> {
    nvs.set_u8(WIFI_KEY, u8::from(enabled))
}

const VOICE_KEY: &str = "voice-request";

/// 返事を受け取っていない発言の ID。
pub fn load_voice(nvs: &EspDefaultNvs) -> Result<Option<String>, EspError> {
    let mut bytes = [0; 40];
    Ok(nvs.get_str(VOICE_KEY, &mut bytes)?.map(str::to_owned))
}

pub fn save_voice(nvs: &EspDefaultNvs, request: Option<&str>) -> Result<(), EspError> {
    match request {
        Some(request) => nvs.set_str(VOICE_KEY, request),
        None => nvs.remove(VOICE_KEY).map(|_| ()),
    }
}

const MET_KEY: &str = "met";

/// ミルナと初めて会い終えたか。
pub fn has_met(nvs: &EspDefaultNvs) -> Result<bool, EspError> {
    Ok(nvs.get_u8(MET_KEY)?.unwrap_or(0) != 0)
}

pub fn save_met(nvs: &EspDefaultNvs, met: bool) -> Result<(), EspError> {
    nvs.set_u8(MET_KEY, u8::from(met))
}

/// 会ったあと、呼び名の答えをまだ届けていないときの値。
const AWAITING_NICKNAME: u8 = 2;

/// 初めて会ったときに聞いた呼び名を、まだ答えていないか。
pub fn awaits_nickname(nvs: &EspDefaultNvs) -> Result<bool, EspError> {
    Ok(nvs.get_u8(MET_KEY)? == Some(AWAITING_NICKNAME))
}

/// 会い終えたことと、呼び名の答えを待っているかを保存する。
pub fn save_nickname_pending(nvs: &EspDefaultNvs, pending: bool) -> Result<(), EspError> {
    nvs.set_u8(MET_KEY, if pending { AWAITING_NICKNAME } else { 1 })
}

const GAME_KEY: &str = "game";

/// 将棋の記録。まだなければ空を返す。
pub fn load_game(nvs: &EspDefaultNvs) -> Result<Vec<u8>, EspError> {
    let mut blob = [0; 64];
    Ok(nvs
        .get_blob(GAME_KEY, &mut blob)?
        .map(<[u8]>::to_vec)
        .unwrap_or_default())
}

pub fn save_game(nvs: &EspDefaultNvs, bytes: &[u8]) -> Result<(), EspError> {
    nvs.set_blob(GAME_KEY, bytes)
}

const NETWORK_KEY: &str = "wifi-network";

pub fn load_network(nvs: &EspDefaultNvs) -> Result<Option<rauna_app::wifi::Credentials>, EspError> {
    let mut blob = [0; 2 + 32 + 64];
    Ok(nvs
        .get_blob(NETWORK_KEY, &mut blob)?
        .and_then(rauna_app::wifi::Credentials::decode))
}

pub fn save_network(
    nvs: &EspDefaultNvs,
    credentials: &rauna_app::wifi::Credentials,
) -> Result<(), EspError> {
    nvs.set_blob(NETWORK_KEY, &credentials.encode())
}
