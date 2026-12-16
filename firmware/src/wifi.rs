use esp_idf_svc::eventloop::EspSystemEventLoop;
use esp_idf_svc::hal::modem::Modem;
use esp_idf_svc::nvs::EspDefaultNvs;
use esp_idf_svc::sntp::{EspSntp, SntpConf};
use esp_idf_svc::sys::{
    ESP_ERR_INVALID_ARG, EspError, esp_wifi_set_storage, wifi_storage_t_WIFI_STORAGE_RAM,
};
use esp_idf_svc::wifi::{
    AuthMethod, ClientConfiguration, Configuration, EspWifi, PmfConfiguration,
};
use rauna_app::ui::Navigation;
use rauna_app::wifi::{Credentials, Network, Security};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

pub fn start(
    modem: Modem<'static>,
    nav: Arc<Mutex<Navigation>>,
    store: Option<Arc<Mutex<EspDefaultNvs>>>,
    clock_synced: Arc<AtomicBool>,
) -> Result<(), Box<dyn std::error::Error>> {
    let mut device = EspWifi::new(modem, EspSystemEventLoop::take()?, None)?;
    EspError::convert(unsafe { esp_wifi_set_storage(wifi_storage_t_WIFI_STORAGE_RAM) })?;
    device.set_configuration(&Configuration::Client(ClientConfiguration::default()))?;
    thread::Builder::new()
        .name("rauna-wifi".into())
        .stack_size(8192)
        .spawn(move || worker(&mut device, &nav, store.as_deref(), clock_synced))?;
    Ok(())
}

fn worker(
    device: &mut EspWifi<'_>,
    nav: &Mutex<Navigation>,
    store: Option<&Mutex<EspDefaultNvs>>,
    clock_synced: Arc<AtomicBool>,
) {
    let mut enabled_before = false;
    let mut scan = None::<(u32, Instant)>;
    let mut connecting = None::<(u32, Instant)>;
    let mut linked = false;
    let mut sntp = None;

    loop {
        let (enabled, scan_request, connect_id, new_attempt) = {
            let state = nav.lock().unwrap();
            let wifi = state.wifi();
            let attempt = wifi.attempt();
            let new = attempt
                .filter(|request| connecting.is_none_or(|(id, _)| id != request.id))
                .cloned();
            (
                wifi.enabled(),
                wifi.request(),
                attempt.map(|request| request.id),
                new,
            )
        };

        if !enabled && enabled_before {
            scan = None;
            connecting = None;
            linked = false;
            drop(sntp.take());
            let _ = device.stop();
            println!("Wi-Fi stopped");
        }
        enabled_before = enabled;

        if enabled {
            if let Some((id, _)) = connecting
                && connect_id != Some(id)
            {
                let _ = device.stop();
                connecting = None;
            }
            if let Some(attempt) = new_attempt {
                linked = false;
                drop(sntp.take());
                scan = None;
                match begin_connection(device, &attempt.credentials) {
                    Ok(()) => {
                        println!("Wi-Fi connection started");
                        connecting = Some((attempt.id, Instant::now()));
                    }
                    Err(error) => {
                        println!("Wi-Fi connection could not start: {error}");
                        finish(nav, store, attempt.id, false);
                    }
                }
            } else if let Some((id, since)) = connecting {
                let has_address = device.is_connected() == Ok(true)
                    && device
                        .sta_netif()
                        .get_ip_info()
                        .is_ok_and(|info| !info.ip.is_unspecified());
                if has_address {
                    linked = finish(nav, store, id, true);
                    if linked {
                        println!("Wi-Fi connected and obtained an IPv4 address");
                        let synced = Arc::clone(&clock_synced);
                        match EspSntp::new_with_callback(&SntpConf::default(), move |_| {
                            if !synced.swap(true, Ordering::Relaxed) {
                                println!("Clock synchronized via SNTP");
                            }
                        }) {
                            Ok(service) => sntp = Some(service),
                            Err(error) => {
                                println!("Clock synchronization could not start: {error}")
                            }
                        }
                    } else {
                        let _ = device.stop();
                    }
                    connecting = None;
                } else if since.elapsed() >= Duration::from_secs(18) {
                    println!("Wi-Fi connection timed out");
                    let _ = device.stop();
                    finish(nav, store, id, false);
                    connecting = None;
                }
            } else {
                if linked && device.is_connected() == Ok(false) {
                    linked = false;
                    drop(sntp.take());
                    nav.lock().unwrap().wifi_mut().disconnected();
                }
                update_scan(device, nav, scan_request, &mut scan);
            }
        }
        thread::sleep(Duration::from_millis(30));
    }
}

fn begin_connection(device: &mut EspWifi<'_>, credentials: &Credentials) -> Result<(), EspError> {
    let invalid = || EspError::from_infallible::<ESP_ERR_INVALID_ARG>();
    let security = credentials.network.security;
    let config = ClientConfiguration {
        ssid: credentials
            .network
            .name
            .as_str()
            .try_into()
            .map_err(|_| invalid())?,
        password: credentials
            .password
            .as_str()
            .try_into()
            .map_err(|_| invalid())?,
        auth_method: match security {
            Security::Open => AuthMethod::None,
            Security::Wpa2 => AuthMethod::WPA2Personal,
            Security::Wpa3 => AuthMethod::WPA3Personal,
        },
        pmf_cfg: PmfConfiguration::Capable {
            required: security == Security::Wpa3,
        },
        ..Default::default()
    };
    if device.is_started()? {
        device.stop()?;
    }
    device.set_configuration(&Configuration::Client(config))?;
    device.start()?;
    device.connect()
}

fn finish(
    nav: &Mutex<Navigation>,
    store: Option<&Mutex<EspDefaultNvs>>,
    id: u32,
    success: bool,
) -> bool {
    let save = {
        let mut state = nav.lock().unwrap();
        if state.wifi().attempt().map(|attempt| attempt.id) != Some(id) {
            return false;
        }
        state.finish_wifi_connection(id, success)
    };
    if let (Some(store), Some(credentials)) = (store, save) {
        match crate::settings::save_network(&store.lock().unwrap(), &credentials) {
            Ok(()) => println!("Wi-Fi connection settings saved"),
            Err(error) => println!("Wi-Fi connection settings could not be saved: {error}"),
        }
    }
    true
}

fn update_scan(
    device: &mut EspWifi<'_>,
    nav: &Mutex<Navigation>,
    request: Option<u32>,
    active: &mut Option<(u32, Instant)>,
) {
    if let Some((id, since)) = *active {
        let done = device.is_scan_done();
        if done == Ok(true) {
            let result = device.get_scan_result().map(|mut found| {
                found.sort_by_key(|ap| std::cmp::Reverse(ap.signal_strength));
                found
                    .into_iter()
                    .filter_map(|ap| {
                        let security = match ap.auth_method? {
                            AuthMethod::None => Security::Open,
                            AuthMethod::WPA2Personal
                            | AuthMethod::WPAWPA2Personal
                            | AuthMethod::WPA2WPA3Personal => Security::Wpa2,
                            AuthMethod::WPA3Personal => Security::Wpa3,
                            _ => return None,
                        };
                        Some(Network {
                            name: ap.ssid.to_string(),
                            security,
                        })
                    })
                    .collect::<Vec<_>>()
            });
            complete_scan(nav, id, result);
            *active = None;
        } else if done.is_err() || since.elapsed() >= Duration::from_secs(8) {
            let _ = device.stop_scan();
            nav.lock().unwrap().wifi_mut().complete(id, Err(()));
            *active = None;
        }
    } else if let Some(id) = request {
        let result = (|| {
            if !device.is_started()? {
                device.start()?;
            }
            device.start_scan(&Default::default(), false)
        })();
        match result {
            Ok(()) => {
                println!("Wi-Fi scan started");
                *active = Some((id, Instant::now()));
            }
            Err(error) => complete_scan(nav, id, Err(error)),
        }
    }
}

fn complete_scan(nav: &Mutex<Navigation>, request: u32, result: Result<Vec<Network>, EspError>) {
    match &result {
        Ok(networks) => println!(
            "Wi-Fi scan finished: {} supported access points",
            networks.len()
        ),
        Err(error) => println!("Wi-Fi scan failed: {error}"),
    }
    nav.lock()
        .unwrap()
        .wifi_mut()
        .complete(request, result.map_err(|_| ()));
}
