mod battery;
mod display;
mod inbox_cache;
mod inbox_client;
#[cfg(feature = "inbox-provision")]
mod inbox_provision;
mod mic;
mod settings;
mod sleep;
mod talk;
mod touch;
mod wifi;

use display::{Display, Overlay};
use rauna_app::clock::Face;
use rauna_app::connect::{self, Link};
use rauna_app::inbox::{Inbox, bitmap};
use rauna_app::levels::Level;
use rauna_app::meeting::{self, Cue, Meeting};
use rauna_app::preview;
use rauna_app::room::{Attire, Occupancy, Pastime, RoomState};
use rauna_app::sleep::{IdleTimer, Lid};
use rauna_app::talk::{Update, voice::Voice};
use rauna_app::ui::{Navigation, Screen, Setting};
use rauna_renderer::{HEIGHT, room::Room};

use esp_idf_svc::hal::gpio::PinDriver;
use esp_idf_svc::hal::peripherals::Peripherals;
use esp_idf_svc::sys::{
    MALLOC_CAP_8BIT, MALLOC_CAP_INTERNAL, MALLOC_CAP_SPIRAM, heap_caps_get_free_size,
};

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant, SystemTime};

fn main() {
    esp_idf_svc::sys::link_patches();
    let peripherals = Peripherals::take().expect("Peripherals unavailable");
    let pins = peripherals.pins;

    // GPIO18 (BAT_EN) holds battery power after the PWR button is released.
    // Keep its driver alive for the whole main loop. GPIO17 is the separate PWR_KEY input.
    let mut battery_enable = PinDriver::output(pins.gpio18).expect("BAT_EN setup failed");
    battery_enable
        .set_high()
        .expect("BAT_EN could not be enabled");
    sleep::release_pins();

    esp_idf_svc::log::EspLogger::initialize_default();
    println!("Battery power hold enabled");
    if let Some(input) = sleep::woken_by() {
        println!("Woken from deep sleep by {input}");
    }
    let watches_inputs = match sleep::watch_inputs() {
        Ok(()) => true,
        Err(error) => {
            println!("Wakeup inputs could not be set up: {error}");
            false
        }
    };
    // USB から設定を書き込む版は、途中で接続が切れないように眠らない。
    let can_sleep = watches_inputs && !cfg!(feature = "inbox-provision");
    if can_sleep && sleep::lid_contact() {
        // 蓋が閉じたままなら、画面を点けずに眠り直す。
        println!("Lid is closed");
        if let Err(error) = sleep::enter(None, true) {
            println!("Deep sleep could not start: {error}");
        }
    }

    let (settings_store, initial, wifi_initial) = match settings::open() {
        Ok((store, levels, wifi)) => (Some(store), levels, wifi),
        Err(error) => {
            println!("Settings could not be loaded: {error}");
            (None, Default::default(), true)
        }
    };
    let mut display = Display::new();
    let mut brightness = initial.get(Level::Brightness);
    if let Err(error) = display.set_brightness(brightness) {
        println!("Brightness could not be applied: {error}");
    }
    println!("Settings loaded: brightness={brightness}%");
    println!("Display initialized");

    // 部屋の背景や履歴の読み込みより先に、接続画面を表示する。
    let demo = cfg!(feature = "inbox-demo");
    let mut connecting = Some(connect::View::new(Instant::now()));
    let mut preview_frame = connecting
        .as_mut()
        .and_then(connect::View::draw)
        .unwrap_or_default();
    display.draw_preview_rows(&preview_frame, 0..HEIGHT);

    let mut room = Room::new().expect("Room initialization failed");
    println!("Room background initialized");

    let mut initial_navigation = Navigation::new(initial, wifi_initial);
    if let Some(store) = &settings_store {
        match settings::load_network(store) {
            Ok(saved) => initial_navigation.wifi_mut().restore(saved),
            Err(error) => println!("Saved Wi-Fi connection could not be read: {error}"),
        }
    }
    if !demo {
        initial_navigation.show(Screen::Connecting);
    }
    let saved_inbox = settings_store.as_ref().filter(|_| !demo).and_then(|store| {
        match inbox_client::Credentials::load(store) {
            Ok(config) => config.map(|config| {
                let voice = Voice::new(Arc::new(config.clone()));
                (voice, inbox_client::Sync::new(config, store))
            }),
            Err(_) => {
                println!("Inbox configuration could not be read");
                None
            }
        }
    });
    let (mut voice, mut inbox_sync, saved_history) = match saved_inbox {
        Some((voice, (sync, history))) => (Some(voice), Some(sync), history),
        None => (None, None, Inbox::default()),
    };
    if let (Some(voice), Some(store)) = (voice.as_mut(), &settings_store)
        && settings::awaits_nickname(store).unwrap_or(false)
    {
        voice.ask_nickname();
    }
    // 眠る前に送った発言。つながったら返事を尋ねる。
    let mut saved_voice = settings_store
        .as_ref()
        .filter(|_| voice.is_some())
        .and_then(|store| {
            settings::load_voice(store).unwrap_or_else(|error| {
                println!("Pending conversation could not be read: {error}");
                None
            })
        });
    let mut resuming = saved_voice.clone();
    // 保存できないときは、起動のたびに初対面にしない。
    let first = !demo
        && settings_store
            .as_ref()
            .is_some_and(|store| settings::has_met(store).is_ok_and(|met| !met));
    let mut meeting = Meeting::new(first);
    let mut inbox = if demo {
        rauna_app::inbox::demo_inbox()
    } else {
        saved_history
    };
    let mut inbox_view = bitmap::View::new(demo);
    let mut sync_online = false;
    let mut previous_online = false;
    let mut was_composing = false;
    let mut room_overlay = None;
    let mut talk: Option<talk::Talk> = None;
    let mut game: Option<rauna_app::game::View> = None;
    let settings_store = settings_store.map(|store| Arc::new(Mutex::new(store)));
    let first_screen = initial_navigation.screen();
    let navigation = Arc::new(Mutex::new(initial_navigation));
    let clock_synced = Arc::new(AtomicBool::new(sleep::kept_clock()));
    let wifi_available = match wifi::start(
        peripherals.modem,
        Arc::clone(&navigation),
        settings_store.clone(),
        Arc::clone(&clock_synced),
    ) {
        Ok(()) => true,
        Err(error) => {
            println!("Wi-Fi setup failed: {error}");
            false
        }
    };
    #[cfg(feature = "inbox-provision")]
    if let Some(store) = settings_store.clone()
        && inbox_provision::start(peripherals.usb_serial, pins.gpio19, pins.gpio20, store).is_err()
    {
        println!("Inbox provisioning could not start");
    }
    let mut battery = match battery::Battery::new(peripherals.adc1, pins.gpio4) {
        Ok(battery) => Some(battery),
        Err(error) => {
            println!("Battery monitor setup failed: {error}");
            None
        }
    };
    match touch::start(
        peripherals.i2c0,
        pins.gpio7,
        pins.gpio47,
        pins.gpio48,
        Arc::clone(&navigation),
    ) {
        Ok(()) => println!("Touch initialized"),
        Err(error) => println!("Touch initialization failed: {error}"),
    }
    if let Err(error) = inbox_client::yield_to_screen() {
        println!("Network threads keep the default priority: {error}");
    }
    let mut previous_screen = first_screen;
    let mut previous_levels = initial;
    let mut previous_committed = initial;
    let mut previous_wifi = wifi_initial;
    let mut wifi_revision = 0;
    let mut previous_clock = None;

    let mut previous_time = Instant::now();
    let mut stats_time = Instant::now();
    let mut frames = 0u32;
    let mut previous_room_state = None;
    let mut idle = IdleTimer::new(Instant::now());
    let mut lid = Lid::new(false);

    loop {
        let now = Instant::now();

        let dt_ms = (now - previous_time).as_secs_f32() * 1000.0;

        previous_time = now;
        let battery_percent = battery.as_mut().and_then(|sensor| sensor.update(now));
        let wall_time = clock_synced.load(Ordering::Relaxed).then(SystemTime::now);
        let room_state = wall_time.filter(|_| !demo).map_or(
            RoomState {
                occupancy: Occupancy::Present,
                attire: Attire::Home,
                pastime: Pastime::Free,
                night: false,
            },
            RoomState::at,
        );
        let room_state = meeting.room(room_state);
        let shows_mic = room_state.shows_mic() && !meeting.is_pending();

        let (
            screen,
            levels,
            committed,
            wifi_enabled,
            wifi_connected,
            wifi_view,
            clock,
            release,
            message_contact,
            link,
            touched,
            forget,
        ) = {
            let mut nav = navigation.lock().unwrap();
            nav.set_mic(shows_mic);
            nav.set_messages_context(inbox.has_unread(), inbox_view.is_detail());
            if !wifi_available {
                if let Some(request) = nav.wifi().request() {
                    nav.wifi_mut().complete(request, Err(()));
                }
                if let Some(id) = nav.wifi().attempt().map(|attempt| attempt.id) {
                    nav.finish_wifi_connection(id, false);
                }
            }
            let screen = nav.screen();
            let wifi = nav.wifi();
            let clock = (screen == Screen::Clock)
                .then(|| Face::new(wall_time, wifi).with_battery(battery_percent));
            let redraw = (screen != previous_screen && clock.is_none())
                || (matches!(
                    screen,
                    Screen::WifiNetworks
                        | Screen::WifiSetup
                        | Screen::Setting(rauna_app::ui::Setting::Wifi)
                ) && wifi.revision() != wifi_revision);
            let link = Link {
                enabled: wifi.enabled(),
                saved: wifi.has_saved(),
                connecting: wifi.attempt().is_some(),
                connected: wifi.is_connected(),
                clock_synced: wall_time.is_some(),
            };
            (
                screen,
                nav.levels(),
                nav.committed_levels(),
                wifi.enabled(),
                wifi.is_connected(),
                redraw.then(|| wifi.view()),
                clock,
                nav.take_release(),
                nav.message_contact(),
                link,
                nav.take_touched(),
                nav.take_forget(),
            )
        };

        let mut greeting = false;
        if screen == Screen::Main {
            let tapped = release.is_some_and(|release| release.near_tap);
            if meeting.is_pending() {
                match meeting.update(tapped, room.is_here(), now) {
                    Some(Cue::Notice) => room.notice(),
                    Some(Cue::Speak) => greeting = true,
                    None => {}
                }
            } else if tapped {
                room.call();
            }
        }
        let show_messages = screen == Screen::Messages;
        let opened = show_messages && previous_screen != Screen::Messages;
        let ready = wifi_enabled && wifi_connected && wall_time.is_some();
        let send_finished = inbox_sync
            .as_mut()
            .and_then(inbox_client::Sync::poll_send)
            .is_some_and(|result| inbox_view.finish_send(result));
        let converted = inbox_sync
            .as_mut()
            .and_then(inbox_client::Sync::poll_conversion)
            .is_some_and(|(id, candidates)| inbox_view.finish_conversion(id, candidates));
        let update = inbox_sync
            .as_mut()
            .zip(settings_store.as_ref())
            .and_then(|(sync, store)| {
                // 会話の間は、TLS 接続を会話だけに使う。
                let ready = ready && talk.is_none() && !voice.as_ref().is_some_and(Voice::is_busy);
                // 入力中は新着を表示しないので、確認の間隔をあけて変換と入力を優先する。
                let composing = show_messages && inbox_view.is_composing();
                let closed = std::mem::replace(&mut was_composing, composing) && !composing;
                let viewing = show_messages && !composing;
                sync.tick(store, &mut inbox, ready, opened || closed, viewing)
            });
        if let Some(result) = update {
            if result != sync_online {
                println!("Inbox sync: {}", if result { "online" } else { "offline" });
            }
            sync_online = result;
        }
        let online = demo || (ready && sync_online);
        let can_talk = demo || ready;

        if screen == Screen::Connecting {
            let view = connecting.get_or_insert_with(|| connect::View::new(now));
            let next = match view.update(link, release, now) {
                Some(connect::Action::Enter) => Some(Screen::Main),
                Some(connect::Action::WifiSettings) => Some(Screen::Setting(Setting::Wifi)),
                Some(connect::Action::Retry) => {
                    navigation.lock().unwrap().wifi_mut().reconnect();
                    None
                }
                None => None,
            };
            if let Some(next) = next {
                navigation.lock().unwrap().show(next);
            }
        } else {
            connecting = None;
        }
        if screen == Screen::Talk {
            let talk = talk.get_or_insert_with(|| talk::Talk::open(demo, can_talk, now));
            let free = inbox_sync.as_ref().is_none_or(inbox_client::Sync::can_send);
            if let Some(next) = talk.update(release, can_talk, voice.as_mut(), free, now) {
                let mut nav = navigation.lock().unwrap();
                if next == Screen::Connecting {
                    nav.wifi_mut().reconnect();
                }
                nav.show(next);
                if meeting.finish() {
                    // 最後の言葉で呼び名を聞いたので、次の録音をその答えとして送る。
                    if let Some(voice) = voice.as_mut() {
                        voice.ask_nickname();
                    }
                    if let Some(store) = &settings_store
                        && let Err(error) =
                            settings::save_nickname_pending(&store.lock().unwrap(), true)
                    {
                        println!("First meeting could not be saved: {error}");
                    }
                }
            }
        } else if let Some(voice) = voice.as_mut() {
            if talk.take().is_some() {
                // 返事を待たずに部屋へ戻ったら、もう出さない。
                voice.cancel();
            }
            if ready
                && let Some(request) = resuming.take()
                && voice.resume(request, SystemTime::now(), now)
            {
                println!("Conversation resumed");
            }
            let free = inbox_sync.as_ref().is_none_or(inbox_client::Sync::can_send);
            // ほかの画面を開いている間と、留守や就寝の間は、返事を出さずに待つ。
            let shown = screen == Screen::Main && shows_mic;
            if (shown || voice.pending().is_none())
                && let Some(update @ (Update::Heard(_) | Update::Reply(_))) = voice.poll(free, now)
            {
                talk = Some(talk::Talk::resume(update, now));
                navigation.lock().unwrap().show(Screen::Talk);
            }
        } else {
            talk = None;
        }
        if screen == Screen::Game {
            let game = game.get_or_insert_with(|| {
                let saved = settings_store.as_ref().map(|store| {
                    settings::load_game(&store.lock().unwrap()).unwrap_or_else(|error| {
                        println!("Game could not be read: {error}");
                        Vec::new()
                    })
                });
                let seed = unsafe { esp_idf_svc::sys::esp_random() };
                rauna_app::game::View::open(&saved.unwrap_or_default(), seed)
            });
            let leaves = game.update(release, now);
            let thought = now.elapsed();
            if thought.as_millis() >= 30 {
                println!("Game: updated in {} ms", thought.as_millis());
            }
            if let Some(bytes) = game.take_save()
                && let Some(store) = &settings_store
                && let Err(error) = settings::save_game(&store.lock().unwrap(), &bytes)
            {
                println!("Game could not be saved: {error}");
            }
            if leaves {
                navigation.lock().unwrap().show(Screen::Main);
            }
        } else {
            game = None;
        }
        if greeting {
            println!("Milna speaks first");
            talk = Some(talk::Talk::speak(&meeting::WORDS, now));
            navigation.lock().unwrap().show(Screen::Talk);
        }
        if let Some((voice, store)) = voice.as_ref().zip(settings_store.as_ref())
            && resuming.is_none()
            && voice.pending() != saved_voice.as_deref()
        {
            saved_voice = voice.pending().map(str::to_owned);
            if let Err(error) = settings::save_voice(&store.lock().unwrap(), saved_voice.as_deref())
            {
                println!("Pending conversation could not be saved: {error}");
            }
        }
        if opened {
            inbox_view.reset();
        }
        let sent_before = inbox_view.sent_count();
        let mut inbox_input = show_messages
            && release
                .is_some_and(|release| inbox_view.release(release, &inbox, online, wall_time));
        // 描画が遅れた間に続けて押したキーは、まとめて反映してから1回だけ描く。
        while show_messages && inbox_view.is_typing() {
            let Some(release) = navigation.lock().unwrap().take_release() else {
                break;
            };
            inbox_input |= inbox_view.release(release, &inbox, online, wall_time);
        }
        if let Some(sync) = inbox_sync.as_mut()
            && sync.can_send()
            && !voice.as_ref().is_some_and(Voice::is_busy)
            && let Some(request) = inbox_view.take_send(inbox_client::send_key, online)
            && let Err(result) = sync.start_send(request)
        {
            inbox_input |= inbox_view.finish_send(result);
        }
        if let Some(sync) = inbox_sync.as_mut()
            && sync.can_send()
            && !voice.as_ref().is_some_and(Voice::is_busy)
        {
            let waiting = inbox_view.is_typing();
            if let Some(request) = inbox_view.take_conversion(online) {
                sync.start_conversion(request);
            }
            inbox_input |= waiting != inbox_view.is_typing();
        }
        let flick_changed =
            show_messages && inbox_view.update_flick(if online { message_contact } else { None });
        if inbox_view.sent_count() != sent_before {
            println!("Inbox demo: message confirmed");
        }

        if wifi_enabled != previous_wifi {
            if let Some(store) = &settings_store
                && let Err(error) = settings::save_wifi(&store.lock().unwrap(), wifi_enabled)
            {
                println!("Wi-Fi setting could not be saved: {error}");
            }
            previous_wifi = wifi_enabled;
        }

        let requested_brightness = levels.get(Level::Brightness);
        if brightness != requested_brightness {
            if let Err(error) = display.set_brightness(requested_brightness) {
                println!("Brightness could not be applied: {error}");
            }
            brightness = requested_brightness;
        }

        if committed != previous_committed {
            if let Some(store) = &settings_store {
                match settings::save(&store.lock().unwrap(), committed) {
                    Ok(()) => println!(
                        "Settings saved: brightness={}%",
                        committed.get(Level::Brightness),
                    ),
                    Err(error) => println!("Settings could not be saved: {error}"),
                }
            }
            previous_committed = committed;
        }

        let talk_update = talk.as_mut().and_then(|talk| talk.view.draw());
        let shows_room =
            screen == Screen::Main || talk.as_ref().is_some_and(|talk| talk.view.shows_room());
        if shows_room {
            preview_frame = Vec::new();
            let talk_changed = talk_update.is_some();
            if let Some((talk, next)) = talk.as_mut().zip(talk_update) {
                talk.overlay = next;
            }
            let acting = talk
                .as_ref()
                .map(|talk| talk.view.acting())
                .unwrap_or_default();
            let updated = room
                .draw(room_state, acting, dt_ms)
                .expect("Room rendering failed");
            // 重ねる表示が変わったら、その下の部屋も含めて描き直す。
            let next_overlay = Some((talk.is_some(), inbox.has_unread(), shows_mic));
            let rows = if room_overlay != next_overlay || talk_changed {
                0..HEIGHT
            } else {
                updated
            };
            room_overlay = next_overlay;
            if previous_room_state != Some(room_state) {
                println!("Room: {:?}", room_state.occupancy);
                previous_room_state = Some(room_state);
                frames = 0;
                stats_time = Instant::now();
            }
            if !rows.is_empty() {
                let overlay = talk.as_ref().map_or(
                    Overlay::Room {
                        unread: inbox.has_unread(),
                        mic: shows_mic,
                    },
                    |talk| Overlay::Talk(&talk.overlay),
                );
                display.draw_room_rows(room.frame(), rows, overlay);
                frames += 1;
            }
        } else if matches!(screen, Screen::Connecting | Screen::Talk | Screen::Game) {
            let connect_update = connecting.as_mut().and_then(connect::View::draw);
            let drawing = Instant::now();
            let game_update = game.as_mut().and_then(rauna_app::game::View::draw);
            if game_update.is_some() {
                println!("Game: drawn in {} ms", drawing.elapsed().as_millis());
            }
            if let Some(next) = talk_update.or(connect_update).or(game_update) {
                // 部屋から切り替わった直後は、比べる画面がない。
                if screen == previous_screen && preview_frame.len() == next.len() {
                    display.draw_changed_rows(&preview_frame, &next);
                } else {
                    display.draw_preview_rows(&next, 0..HEIGHT);
                }
                preview_frame = next;
            }
        } else if show_messages {
            if opened
                || inbox_input
                || send_finished
                || converted
                || flick_changed
                || update == Some(true)
                || online != previous_online
            {
                let next = inbox_view
                    .draw(&mut inbox, online)
                    .expect("Decoding inbox preview failed");
                if opened {
                    display.draw_preview_rows(&next, 0..HEIGHT);
                } else {
                    display.draw_changed_rows(&preview_frame, &next);
                }
                preview_frame = next;
                if (inbox_input || converted) && !inbox_view.is_typing() {
                    navigation.lock().unwrap().drop_releases();
                }
            }
        } else if wifi_view.is_some() || clock != previous_clock && clock.is_some() {
            let next = if let Some(face) = clock {
                preview::decode_clock(face)
            } else {
                let wifi = wifi_view.unwrap();
                wifi_revision = wifi.revision;
                preview::decode(screen, levels, &wifi)
            }
            .expect("Decoding preview failed");
            if screen == previous_screen {
                display.draw_changed_rows(&preview_frame, &next);
            } else {
                display.draw_preview_rows(&next, 0..HEIGHT);
            }
            preview_frame = next;
        } else if let Some(level) = screen.level()
            && levels.get(level) != previous_levels.get(level)
        {
            preview::update_level(&mut preview_frame, level, levels)
                .expect("Updating slider failed");
            display.draw_preview_rows(&preview_frame, preview::SLIDER_ROWS);
        }
        if !shows_room {
            room_overlay = None;
        }
        if let Some((sync, store)) = inbox_sync.as_mut().zip(settings_store.as_ref()) {
            sync.checkpoint(store, &mut inbox);
        }
        let sending = inbox_sync
            .as_ref()
            .is_some_and(inbox_client::Sync::is_sending)
            || voice.as_ref().is_some_and(|voice| voice.is_uploading(now));
        let active = touched
            || sending
            || sleep::power_button_pressed()
            || talk.as_ref().is_some_and(|talk| talk.view.keeps_awake());
        if voice.as_mut().is_some_and(Voice::take_named)
            && let Some(store) = &settings_store
            && let Err(error) = settings::save_nickname_pending(&store.lock().unwrap(), false)
        {
            println!("Nickname answer could not be saved: {error}");
        }
        if forget && let Some(store) = &settings_store {
            let store = store.lock().unwrap();
            // 戻す前に話したことの返事は、初対面のあとに出さない。
            match settings::save_voice(&store, None)
                .and_then(|()| settings::save_met(&store, false))
            {
                Ok(()) => println!("First meeting will start over"),
                Err(error) => println!("First meeting could not be reset: {error}"),
            }
        }
        // 戻せたことが分かるように、画面を消して眠る。
        let expired = idle.expired(active, now) || forget;
        let lid_closed = can_sleep && lid.update(sleep::lid_contact(), now);
        // 蓋を閉じたら録音中でも眠る。LINE と音声の送信だけは終わるまで待つ。
        if can_sleep && (expired || lid_closed && !sending) {
            println!("Entering deep sleep: lid closed={lid_closed}");
            // 録音を終えてマイクを閉じ、NVS への書き込みが終わるのを待つ。
            talk = None;
            let _saving = settings_store.as_ref().map(|store| store.lock().unwrap());
            if let Err(error) = sleep::enter(Some(&mut display), lid_closed) {
                println!("Deep sleep could not start: {error}");
                idle = IdleTimer::new(now);
                lid = Lid::new(false);
            }
        }
        previous_clock = clock;
        previous_levels = levels;
        previous_online = online;

        if screen != previous_screen {
            println!("Screen: {screen:?}");
            previous_screen = screen;
            frames = 0;
            stats_time = Instant::now();
        }

        let elapsed = stats_time.elapsed().as_secs_f32();

        if screen == Screen::Main && frames > 0 && elapsed >= 1.0 {
            let fps = frames as f32 / elapsed;

            let internal =
                unsafe { heap_caps_get_free_size(MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT) };

            let psram = unsafe { heap_caps_get_free_size(MALLOC_CAP_SPIRAM) };

            println!(
                "FPS: {:.1} | SRAM: {} KiB | PSRAM: {} KiB",
                fps,
                internal / 1024,
                psram / 1024,
            );

            frames = 0;
            stats_time = Instant::now();
        }

        thread::sleep(Duration::from_millis(
            if shows_room
                && previous_room_state.is_some_and(|state| state.occupancy != Occupancy::Empty)
            {
                1
            } else {
                10
            },
        ));
    }
}
