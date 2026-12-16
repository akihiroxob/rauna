use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use esp_idf_svc::hal::delay::TickType;
use esp_idf_svc::hal::usb_serial::{
    USB_SERIAL, UsbDMinGpio, UsbDPlusGpio, UsbSerialConfig, UsbSerialDriver,
};
use esp_idf_svc::nvs::EspDefaultNvs;
use esp_idf_svc::sys::usb_serial_jtag_wait_tx_done;

use crate::inbox_client::Credentials;

const PREFIX: &str = "RAUNA-INBOX ";

pub fn start(
    serial: USB_SERIAL<'static>,
    dm: UsbDMinGpio<'static>,
    dp: UsbDPlusGpio<'static>,
    store: Arc<Mutex<EspDefaultNvs>>,
) -> Result<(), Box<dyn std::error::Error>> {
    let mut serial =
        UsbSerialDriver::new(serial, dm, dp, &UsbSerialConfig::new().rx_buffer_size(512))?;
    std::thread::Builder::new()
        .name("rauna-provision".into())
        .stack_size(6144)
        .spawn(move || {
            let deadline = Instant::now() + Duration::from_secs(120);
            let timeout = TickType::new_millis(100).ticks();
            let mut line = Vec::with_capacity(320);
            let mut overflow = false;
            let mut data = [0; 96];
            while Instant::now() < deadline {
                let Some(bytes) = serial
                    .read(&mut data, timeout)
                    .ok()
                    .and_then(|count| data.get(..count))
                else {
                    break;
                };
                for &byte in bytes {
                    if byte != b'\n' {
                        if line.len() < 319 {
                            line.push(byte);
                        } else {
                            overflow = true;
                        }
                        continue;
                    }
                    if !overflow
                        && let Ok(line) = std::str::from_utf8(&line)
                        && let Some(value) = line.trim_end_matches('\r').strip_prefix(PREFIX)
                    {
                        let result = value
                            .split_once(' ')
                            .map(|(url, token)| format!("{url}\n{token}"))
                            .filter(|config| {
                                config.len() < 300 && Credentials::parse(config).is_some()
                            })
                            .is_some_and(|config| {
                                store
                                    .lock()
                                    .unwrap()
                                    .set_str("inbox-config", &config)
                                    .is_ok()
                            });
                        let status: &[u8] = if result {
                            b"RAUNA-INBOX OK\r\n"
                        } else {
                            b"RAUNA-INBOX ERROR\r\n"
                        };
                        let _ = serial.write(status, timeout);
                        unsafe { usb_serial_jtag_wait_tx_done(timeout) };
                        if result {
                            return;
                        }
                    }
                    line.clear();
                    overflow = false;
                }
            }
        })?;
    Ok(())
}
