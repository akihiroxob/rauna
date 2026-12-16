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
