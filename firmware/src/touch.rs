use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use esp_idf_svc::hal::delay::TickType;
use esp_idf_svc::hal::gpio::{Gpio7, Gpio47, Gpio48, PinDriver};
use esp_idf_svc::hal::i2c::{I2C0, I2cConfig, I2cDriver};
use esp_idf_svc::hal::units::Hertz;
use esp_idf_svc::sys::EspError;
use rauna_app::ui::{DISPLAY_SIZE, Navigation, Point, PointerEvent};

const TOUCH_ADDRESS: u8 = 0x15;
const TOUCH_STATUS: u8 = 0x02;
// 旧 I2C ドライバはタイムアウト時のリセットと割り込みが競合し、メモリを壊すことがある。
// TLS や Wi-Fi、フラッシュ書き込みで割り込みが遅れても、タイムアウトしない長さにする。
const I2C_TIMEOUT_MS: u64 = 1000;

pub fn start(
    i2c0: I2C0<'static>,
    reset: Gpio7<'static>,
    sda: Gpio47<'static>,
    scl: Gpio48<'static>,
    navigation: Arc<Mutex<Navigation>>,
) -> Result<(), Box<dyn std::error::Error>> {
    let mut reset = PinDriver::output(reset)?;
    reset.set_high()?;
    thread::sleep(Duration::from_millis(200));
    reset.set_low()?;
    thread::sleep(Duration::from_millis(200));
    reset.set_high()?;
    thread::sleep(Duration::from_millis(200));

    let mut i2c = I2cDriver::new(i2c0, sda, scl, &I2cConfig::new().baudrate(Hertz(300_000)))?;
    read_contact(&mut i2c)?;

    thread::Builder::new()
        .name("rauna-touch".into())
        .stack_size(6144)
        .spawn(move || {
            let _reset = reset;
            let mut last = None;
            let mut empty_sample = false;
            let mut wait_for_release = false;
            loop {
                let event = match read_contact(&mut i2c) {
                    Ok(Some(point)) if !wait_for_release => {
                        empty_sample = false;
                        match last.replace(point) {
                            Some(previous) if previous != point => Some(PointerEvent::Move(point)),
                            Some(_) => None,
                            None => Some(PointerEvent::Down(point)),
                        }
                    }
                    Ok(Some(_)) => None,
                    Ok(None) => {
                        // Ignore a single empty report during an otherwise continuous touch.
                        let confirmed = std::mem::replace(&mut empty_sample, true);
                        if confirmed {
                            wait_for_release = false;
                            last.take().map(PointerEvent::Up)
                        } else {
                            None
                        }
                    }
                    Err(_) => {
                        wait_for_release |= last.take().is_some();
                        Some(PointerEvent::Cancel)
                    }
                };
                if let Some(event) = event {
                    navigation.lock().unwrap().handle(event);
                }
                thread::sleep(Duration::from_millis(4));
            }
        })?;
    Ok(())
}

fn read_contact(i2c: &mut I2cDriver<'_>) -> Result<Option<Point>, EspError> {
    let mut report = [0; 5];
    i2c.write_read(
        TOUCH_ADDRESS,
        &[TOUCH_STATUS],
        &mut report,
        TickType::new_millis(I2C_TIMEOUT_MS).ticks(),
    )?;
    if report[0] & 0x0f == 0 || report[1] >> 6 == 1 {
        return Ok(None);
    }

    let x = i32::from(u16::from_be_bytes([report[1] & 0x0f, report[2]]));
    let y = i32::from(u16::from_be_bytes([report[3] & 0x0f, report[4]]));

    // Match the vendor's 0xC0 panel orientation and keep the inclusive edge in bounds.
    Ok(Some(Point {
        x: (DISPLAY_SIZE - x).min(DISPLAY_SIZE - 1),
        y: (DISPLAY_SIZE - y).min(DISPLAY_SIZE - 1),
    }))
}
