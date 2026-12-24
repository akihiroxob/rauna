use std::ptr;
use std::sync::{Arc, Mutex, OnceLock};
use std::thread;
use std::time::Duration;

use esp_idf_svc::hal::gpio::{Gpio7, Gpio47, Gpio48, Pin, PinDriver};
use esp_idf_svc::hal::i2c::{I2C0, I2c};
use esp_idf_svc::sys::{
    EspError, i2c_addr_bit_len_t_I2C_ADDR_BIT_LEN_7, i2c_del_master_bus, i2c_device_config_t,
    i2c_master_bus_add_device, i2c_master_bus_config_t, i2c_master_bus_config_t__bindgen_ty_1,
    i2c_master_bus_handle_t, i2c_master_bus_rm_device, i2c_master_dev_handle_t,
    i2c_master_transmit_receive, i2c_new_master_bus, soc_periph_i2c_clk_src_t_I2C_CLK_SRC_DEFAULT,
};
use rauna_app::ui::{DISPLAY_SIZE, Navigation, Point, PointerEvent};

const TOUCH_ADDRESS: u16 = 0x15;
const TOUCH_STATUS: u8 = 0x02;
const I2C_TIMEOUT_MS: i32 = 1000;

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

    // 起動時に一度だけ初期化結果を待つ。タッチの監視はその後も続く。
    let startup = Arc::new(OnceLock::new());
    let initialized = Arc::clone(&startup);
    thread::Builder::new()
        .name("rauna-touch".into())
        .stack_size(6144)
        .spawn(move || {
            let _reset = reset;
            // バスのハンドルと GPIO の所有権をタッチスレッドに閉じ込める。
            let mut i2c = match TouchBus::new(i2c0, sda, scl).and_then(|mut bus| {
                read_contact(&mut bus)?;
                Ok(bus)
            }) {
                Ok(bus) => bus,
                Err(error) => {
                    let _ = initialized.set(Err(error));
                    return;
                }
            };
            let _ = initialized.set(Ok(()));
            drop(initialized);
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
    (*startup.wait())?;
    Ok(())
}

struct TouchBus {
    bus: i2c_master_bus_handle_t,
    device: i2c_master_dev_handle_t,
    _port: I2C0<'static>,
    _sda: Gpio47<'static>,
    _scl: Gpio48<'static>,
}

impl TouchBus {
    fn new(
        port: I2C0<'static>,
        sda: Gpio47<'static>,
        scl: Gpio48<'static>,
    ) -> Result<Self, EspError> {
        // esp-idf-hal の I2cDriver は旧 API を使うため、ESP-IDF の新 API を直接呼ぶ。
        let mut bus_config = i2c_master_bus_config_t {
            i2c_port: I2C0::port() as _,
            sda_io_num: sda.pin() as _,
            scl_io_num: scl.pin() as _,
            __bindgen_anon_1: i2c_master_bus_config_t__bindgen_ty_1 {
                clk_source: soc_periph_i2c_clk_src_t_I2C_CLK_SRC_DEFAULT,
            },
            glitch_ignore_cnt: 7,
            ..Default::default()
        };
        bus_config.flags.set_enable_internal_pullup(1);
        let mut link = Self {
            bus: ptr::null_mut(),
            device: ptr::null_mut(),
            _port: port,
            _sda: sda,
            _scl: scl,
        };
        let device_config = i2c_device_config_t {
            dev_addr_length: i2c_addr_bit_len_t_I2C_ADDR_BIT_LEN_7,
            device_address: TOUCH_ADDRESS,
            scl_speed_hz: 300_000,
            ..Default::default()
        };
        // ESP-IDF は呼び出し中に設定を読み、ハンドルを指定先に書き込む。
        unsafe {
            EspError::convert(i2c_new_master_bus(&bus_config, &mut link.bus))?;
            EspError::convert(i2c_master_bus_add_device(
                link.bus,
                &device_config,
                &mut link.device,
            ))?;
        }
        Ok(link)
    }

    fn read_status(&mut self, report: &mut [u8; 5]) -> Result<(), EspError> {
        // コールバックを登録していないため、転送は呼び出しの中で完了する。
        EspError::convert(unsafe {
            i2c_master_transmit_receive(
                self.device,
                &TOUCH_STATUS,
                1,
                report.as_mut_ptr(),
                report.len(),
                I2C_TIMEOUT_MS,
            )
        })
    }
}

impl Drop for TouchBus {
    fn drop(&mut self) {
        // デバイスの追加だけ失敗した場合も、作成済みのバスを解放する。
        unsafe {
            if !self.device.is_null() {
                i2c_master_bus_rm_device(self.device);
            }
            if !self.bus.is_null() {
                i2c_del_master_bus(self.bus);
            }
        }
    }
}

fn read_contact(i2c: &mut TouchBus) -> Result<Option<Point>, EspError> {
    let mut report = [0; 5];
    i2c.read_status(&mut report)?;
    if report[0] & 0x0f == 0 || report[1] >> 6 == 1 {
        return Ok(None);
    }

    let x = i32::from(u16::from_be_bytes([report[1] & 0x0f, report[2]]));
    let y = i32::from(u16::from_be_bytes([report[3] & 0x0f, report[4]]));

    // Match the vendor's 0xC0 panel orientation and keep the inclusive edge in bounds.
    let panel_x = (DISPLAY_SIZE - x).clamp(0, DISPLAY_SIZE - 1) as usize;
    let panel_y = (DISPLAY_SIZE - y).clamp(0, DISPLAY_SIZE - 1) as usize;
    // Undo the rotation the display applies to the image.
    let (x, y) = crate::display::panel_to_screen(panel_x, panel_y);
    Ok(Some(Point {
        x: x as i32,
        y: y as i32,
    }))
}
