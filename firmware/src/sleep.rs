//! Deep Sleep に入る処理と、起きたときの後始末。起きると `main` の初めから動き直す。

use esp_idf_svc::sys::{
    EspError, esp_deep_sleep_start, esp_sleep_enable_ext0_wakeup, esp_sleep_enable_ext1_wakeup_io,
    esp_sleep_ext1_wakeup_mode_t_ESP_EXT1_WAKEUP_ANY_LOW, esp_sleep_get_ext1_wakeup_status,
    esp_sleep_get_wakeup_cause, esp_sleep_source_t_ESP_SLEEP_WAKEUP_EXT0,
    esp_sleep_source_t_ESP_SLEEP_WAKEUP_EXT1, esp_wifi_stop, gpio_config, gpio_config_t,
    gpio_get_level, gpio_hold_dis, gpio_hold_en, gpio_mode_t_GPIO_MODE_INPUT,
    gpio_pullup_t_GPIO_PULLUP_ENABLE, rtc_gpio_pullup_en,
};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use crate::display::Display;

/// 蓋のリードスイッチ。GND につなぎ、蓋を閉じて磁石が近づくと LOW になる。
const LID: i32 = 1;
// どちらも基板で3.3 Vに引き上げられ、押すか触れると LOW になる。
const TOUCH_INT: i32 = 6;
const PWR_KEY: i32 = 17;
/// 眠っている間も HIGH を保つ出力。タッチの監視と、電池の電源に要る。
const HELD: [i32; 2] = [7, 18];

/// 2026年より前なら、時刻を合わせる前に眠っている。
const CLOCK_SET: Duration = Duration::from_secs(1_767_225_600);

/// 電源ボタン・タッチの割り込み線・蓋を読めるようにする。
pub fn watch_inputs() -> Result<(), EspError> {
    let config = gpio_config_t {
        pin_bit_mask: 1 << TOUCH_INT | 1 << PWR_KEY,
        mode: gpio_mode_t_GPIO_MODE_INPUT,
        ..Default::default()
    };
    EspError::convert(unsafe { gpio_config(&config) })?;
    let lid = gpio_config_t {
        pin_bit_mask: 1 << LID,
        mode: gpio_mode_t_GPIO_MODE_INPUT,
        pull_up_en: gpio_pullup_t_GPIO_PULLUP_ENABLE,
        ..Default::default()
    };
    EspError::convert(unsafe { gpio_config(&lid) })
}

/// 眠る前に固定したピンを、プログラムから使えるように戻す。
/// 起こすためのピンは、ESP-IDF が眠るときに固定している。
/// 電池の電源が切れないよう、GPIO18 を HIGH にしてから呼ぶ。
pub fn release_pins() {
    for pin in HELD.into_iter().chain([LID, TOUCH_INT, PWR_KEY]) {
        if let Err(error) = EspError::convert(unsafe { gpio_hold_dis(pin) }) {
            println!("GPIO{pin} could not be released: {error}");
        }
    }
}

/// Deep Sleep から起きたときに、起こした入力の名前を返す。
pub fn woken_by() -> Option<&'static str> {
    let cause = unsafe { esp_sleep_get_wakeup_cause() };
    if cause == esp_sleep_source_t_ESP_SLEEP_WAKEUP_EXT0 {
        return Some("lid opening");
    }
    if cause != esp_sleep_source_t_ESP_SLEEP_WAKEUP_EXT1 {
        return None;
    }
    let pins = unsafe { esp_sleep_get_ext1_wakeup_status() };
    Some(if pins & (1 << PWR_KEY) != 0 {
        "power button"
    } else if pins & (1 << LID) != 0 {
        "lid closing"
    } else {
        "touch"
    })
}

/// 眠っている間も進んだ時計を、次の SNTP 同期まで使えるか。
pub fn kept_clock() -> bool {
    woken_by().is_some()
        && SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .is_ok_and(|time| time >= CLOCK_SET)
}

pub fn power_button_pressed() -> bool {
    is_low(PWR_KEY)
}

pub fn lid_contact() -> bool {
    is_low(LID)
}

fn is_low(pin: i32) -> bool {
    unsafe { gpio_get_level(pin) == 0 }
}

/// 蓋が開いているときに、操作で起きるようにする。
fn wake_on_press() -> Result<(), EspError> {
    // 蓋が閉じたときも起きる。起動時に、蓋を開けるまで眠り直す。
    let mut wake = 1 << PWR_KEY | 1 << LID;
    // LOW のままの線を待つとすぐ起きてしまうので、そのときはボタンだけで起こす。
    if is_low(TOUCH_INT) {
        println!("Touch wakeup skipped: interrupt line is low");
    } else {
        wake |= 1 << TOUCH_INT;
    }
    EspError::convert(unsafe {
        esp_sleep_enable_ext1_wakeup_io(wake, esp_sleep_ext1_wakeup_mode_t_ESP_EXT1_WAKEUP_ANY_LOW)
    })
}

/// 起こす入力と電源を確保できないときは、眠らずにエラーを返す。
/// 画面を点ける前なら `display` は `None`。
pub fn enter(display: Option<&mut Display>, lid_closed: bool) -> Result<(), EspError> {
    // 眠っている間も、蓋の線を HIGH に引き上げておく。
    EspError::convert(unsafe { rtc_gpio_pullup_en(LID) })?;
    if lid_closed || lid_contact() {
        // 閉じている間は、蓋を開けたときだけ起こす。
        EspError::convert(unsafe { esp_sleep_enable_ext0_wakeup(LID, 1) })?;
    } else {
        wake_on_press()?;
    }
    for pin in HELD {
        if let Err(error) = EspError::convert(unsafe { gpio_hold_en(pin) }) {
            release_pins();
            return Err(error);
        }
    }
    if let Some(Err(error)) = display.map(Display::sleep) {
        println!("Display could not be turned off: {error}");
    }
    unsafe {
        // Wi-Fi がオフのときは失敗するが、止まっていれば問題ない。
        esp_wifi_stop();
        esp_deep_sleep_start()
    }
}
