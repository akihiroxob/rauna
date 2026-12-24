mod inbox_cache;
mod inbox_client;
mod messages;
mod room;
mod settings;
mod talk;
mod ui;

use minifb::{Key, KeyRepeat, MouseButton, Window, WindowOptions};
use rauna_app::clock::Face;
use rauna_app::connect::{self, Link};
use rauna_app::levels::Level;
use rauna_app::meeting::{self, Cue, Meeting};
use rauna_app::room::{Acting, RoomState};
use rauna_app::sleep::IdleTimer;
use rauna_app::talk::{Update, voice::Voice};
use rauna_app::ui::{DISPLAY_SIZE, Navigation, Point, Screen, Setting};
use rauna_app::wifi::{Network, Security};
use rauna_renderer::{AlignedAsset, HEIGHT, Renderer, WIDTH, milna::Clip};
use std::time::{Duration, Instant, SystemTime};

const FOX_BYTES: &[u8; include_bytes!("../../assets/Fox.a3d").len()] =
    include_bytes!("../../assets/Fox.a3d");
static FOX: AlignedAsset<{ FOX_BYTES.len() }> = AlignedAsset(*FOX_BYTES);

const MILNA_CLIPS: [u32; 3] = [Clip::Idle as u32, Clip::Wave as u32, Clip::Walk as u32];

fn rgb565_to_rgb888(pixel: u16) -> u32 {
    let r = u32::from((pixel >> 11) & 0x1f) * 255 / 31;
    let g = u32::from((pixel >> 5) & 0x3f) * 255 / 63;
    let b = u32::from(pixel & 0x1f) * 255 / 31;
    (r << 16) | (g << 8) | b
}

const _: () = assert!(WIDTH == DISPLAY_SIZE as usize && HEIGHT == DISPLAY_SIZE as usize);

fn within_display(x: usize, y: usize) -> bool {
    Point {
        x: x as i32,
        y: y as i32,
    }
    .inside_display()
}

fn draw_frame(renderer: &mut Renderer, screen: &mut [u32], dt_ms: f32) -> Result<(), &'static str> {
    renderer.render(dt_ms, |y, rows, pixels| {
        let tile = &mut screen[y * WIDTH..(y + rows) * WIDTH];
        for (index, (dst, &src)) in tile.iter_mut().zip(pixels).enumerate() {
            let x = index % WIDTH;
            let y = y + index / WIDTH;
            *dst = if within_display(x, y) {
                rgb565_to_rgb888(src)
            } else {
                0
            };
        }
    })
}

enum MainScene {
    Room(room::Preview),
    /// 数字キーで切り替える動きの番号も持つ。
    Model(Renderer, [u32; 3]),
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let arguments: Vec<_> = std::env::args().skip(1).collect();
    let demo = arguments.as_slice() == ["--demo"];
    let mut scene = match arguments.as_slice() {
        [] => MainScene::Room(room::Preview::new()?),
        [flag] if flag == "--demo" || flag == "--awake" => MainScene::Room(room::Preview::new()?),
        [flag] if flag == "--model" => MainScene::Model(Renderer::milna_home()?, MILNA_CLIPS),
        [flag] if flag == "--fox" => MainScene::Model(Renderer::new(&FOX.0)?, [0, 1, 2]),
        _ => return Err("Usage: rauna-simulator [--demo | --awake | --model | --fox]".into()),
    };
    let mut window = Window::new("Rauna Simulator", WIDTH, HEIGHT, WindowOptions::default())?;
    window.set_target_fps(30);
    if (demo || arguments.as_slice() == ["--awake"])
        && let MainScene::Room(room) = &mut scene
    {
        room.start_present(&mut window);
    }
    let client = if demo {
        None
    } else {
        inbox_client::Client::from_env()?
    };
    let settings_path = settings::path();
    let mut cache = client
        .as_ref()
        .zip(settings_path.as_deref())
        .and_then(|(client, path)| {
            match inbox_cache::Cache::open(path.with_file_name("inbox-cache"), client.cache_scope())
            {
                Ok(cache) => Some(cache),
                Err(error) => {
                    eprintln!("Inbox cache could not be opened: {error}");
                    None
                }
            }
        });
    let mut voice = client
        .clone()
        .map(|client| Voice::new(std::sync::Arc::new(client)));
    if let Some(voice) = voice.as_mut()
        && settings_path.as_deref().is_some_and(settings::awaits_nickname)
    {
        voice.ask_nickname();
    }
    let mut sync = client.map(inbox_client::Sync::new);
    let mut inbox = if demo {
        rauna_app::inbox::demo_inbox()
    } else if let Some(cache) = &cache {
        cache.load().unwrap_or_else(|error| {
            eprintln!("Inbox cache could not be read: {error}");
            Default::default()
        })
    } else {
        Default::default()
    };
    let mut messages = messages::View::new(demo);
    let mut sync_online = demo;
    let mut previous_online = false;
    let mut lid_was_closed = false;

    let mut screen = vec![0; WIDTH * HEIGHT];
    let mut dimmed = vec![0; WIDTH * HEIGHT];
    let (initial, wifi_initial) = settings_path.as_deref().map_or_else(
        || (Default::default(), true),
        |path| {
            settings::load(path).unwrap_or_else(|error| {
                eprintln!("Settings could not be loaded: {error}");
                (Default::default(), true)
            })
        },
    );
    let mut navigation = Navigation::new(initial, wifi_initial);
    let mut previous_levels = initial;
    let mut previous_committed = initial;
    let mut previous_wifi = wifi_initial;
    let mut wifi_revision = 0;
    let mut scan = None;
    let mut connection = None;
    let mut mouse = ui::MouseInput::default();
    let mut started = Instant::now();
    let mut connecting = connect::View::new(started);
    if matches!(scene, MainScene::Room(_)) {
        navigation.show(Screen::Connecting);
    }
    let mut talk: Option<talk::Talk> = None;
    let mut game: Option<rauna_app::game::View> = None;
    let is_room = matches!(scene, MainScene::Room(_));
    let first = || {
        is_room
            && !demo
            && settings_path
                .as_deref()
                .is_some_and(|path| !settings::has_met(path))
    };
    let mut meeting = Meeting::new(first());
    let mut previous_screen = Screen::Main;
    let mut previous_clock = None;
    let battery_levels = [Some(80), Some(15), None];
    let mut battery_index = 0;
    let mut previous_time = Instant::now();
    let mut idle = IdleTimer::new(started);
    let mut asleep = false;
    while window.is_open() && !window.is_key_down(Key::Escape) {
        let now = Instant::now();
        let dt_ms = (now - previous_time).as_secs_f32() * 1000.0;
        previous_time = now;

        let wall_time = if let MainScene::Room(room) = &mut scene {
            let time = room.update(&mut window);
            if room.lid_closed() {
                lid_was_closed = true;
                asleep = true;
                if let Some(talk) = &mut talk {
                    talk.view.lid_closed();
                }
                navigation.handle(rauna_app::ui::PointerEvent::Cancel);
                mouse = ui::MouseInput::default();
                dimmed.fill(0);
                window.update_with_buffer(&dimmed, WIDTH, HEIGHT)?;
                continue;
            }
            let active = navigation.take_touched()
                || talk.as_ref().is_some_and(|talk| talk.view.keeps_awake())
                || sync.as_ref().is_some_and(inbox_client::Sync::is_sending);
            if voice.as_mut().is_some_and(Voice::take_named)
                && let Some(path) = &settings_path
                && let Err(error) = settings::save_nickname_pending(path, false)
            {
                eprintln!("Nickname answer could not be saved: {error}");
            }
            let forget = navigation.take_forget();
            if forget
                && let Some(path) = &settings_path
                && let Err(error) = settings::save_met(path, false)
            {
                eprintln!("First meeting could not be reset: {error}");
            }
            if !asleep
                && (idle.expired(active, now)
                    || forget
                    || window.is_key_pressed(Key::S, KeyRepeat::No))
            {
                asleep = true;
                talk = None;
                dimmed.fill(0);
            }
            if asleep {
                if !lid_was_closed && !window.get_mouse_down(MouseButton::Left) {
                    window.update_with_buffer(&dimmed, WIDTH, HEIGHT)?;
                    continue;
                }
                // 実機は起動し直すので、接続画面から始める。
                asleep = false;
                talk = None;
                idle = IdleTimer::new(now);
                started = now;
                room.wake()?;
                meeting = Meeting::new(first());
                if let Some(voice) = &mut voice
                    && let Some(request) = voice.pending().map(str::to_owned)
                {
                    voice.cancel();
                    voice.resume(request, SystemTime::now(), now);
                }
                navigation =
                    Navigation::new(navigation.committed_levels(), navigation.wifi().enabled());
                navigation.show(Screen::Connecting);
                connecting = connect::View::new(now);
                mouse = ui::MouseInput::default();
            }
            time
        } else {
            SystemTime::now()
        };

        let room_state = meeting.room(RoomState::at(wall_time));
        let shows_mic = is_room && room_state.shows_mic() && !meeting.is_pending();
        navigation.set_mic(shows_mic);
        navigation.set_messages_context(inbox.has_unread(), messages.is_detail());
        let release = mouse.update(&window, &mut navigation);
        let message_contact = navigation.message_contact();
        // 円形画面の外へ出たドラッグなど、ナビゲーションが取り消した操作は渡さない。
        let release = navigation.take_release().and(release);
        if navigation.screen() == Screen::Main
            && let MainScene::Room(room) = &mut scene
        {
            let tapped = release.is_some_and(|release| release.near_tap);
            if meeting.is_pending() {
                match meeting.update(tapped, room.is_here(), now) {
                    Some(Cue::Notice) => room.notice(),
                    Some(Cue::Speak) => {
                        talk = Some(talk::Talk::speak(&meeting::WORDS, now));
                        navigation.show(Screen::Talk);
                    }
                    None => {}
                }
            } else if tapped {
                room.call();
            }
        }
        let request = navigation.wifi().request();
        if let Some(id) = request {
            let (current_id, since) = *scan.get_or_insert((id, now));
            if current_id != id {
                scan = Some((id, now));
            } else if now - since >= Duration::from_millis(500) {
                let networks =
                    ["Rauna Demo", "Studio", "Guest", "Library", "Workshop"].map(|name| Network {
                        name: name.into(),
                        security: if name == "Guest" {
                            Security::Open
                        } else {
                            Security::Wpa2
                        },
                    });
                navigation.wifi_mut().complete(id, Ok(networks.to_vec()));
                scan = None;
            }
        } else {
            scan = None;
        }
        if let Some(attempt) = navigation.wifi().attempt() {
            let id = attempt.id;
            let (active, since) = *connection.get_or_insert((id, now));
            if active != id {
                connection = Some((id, now));
            } else if now - since >= Duration::from_millis(650) {
                let success = attempt.credentials.network.security == Security::Open
                    || attempt.credentials.password == "raunademo";
                navigation.finish_wifi_connection(id, success);
                connection = None;
            }
        } else {
            connection = None;
        }
        if navigation.screen() == Screen::Connecting {
            if previous_screen != Screen::Connecting {
                connecting = connect::View::new(now);
            }
            // Mac では保存済みの接続先につながる流れを、時間だけ再現する。
            let elapsed = now.duration_since(started);
            let link = Link {
                enabled: navigation.wifi().enabled(),
                saved: true,
                connecting: elapsed < Duration::from_millis(1500),
                connected: navigation.wifi().enabled() && elapsed >= Duration::from_millis(1500),
                clock_synced: elapsed >= Duration::from_millis(2500),
            };
            match connecting.update(link, release, now) {
                Some(connect::Action::Enter) => navigation.show(Screen::Main),
                Some(connect::Action::WifiSettings) => {
                    navigation.show(Screen::Setting(Setting::Wifi));
                }
                Some(connect::Action::Retry) | None => {}
            }
        }
        if navigation.screen() == Screen::Talk {
            let online = navigation.wifi().enabled();
            let talk = talk.get_or_insert_with(|| talk::Talk::open(demo, online, now));
            let free = sync.as_ref().is_none_or(inbox_client::Sync::can_send);
            if let Some(next) = talk.update(release, online, voice.as_mut(), free, now) {
                navigation.show(next);
                if meeting.finish() {
                    // 最後の言葉で呼び名を聞いたので、次の録音をその答えとして送る。
                    if let Some(voice) = voice.as_mut() {
                        voice.ask_nickname();
                    }
                    if let Some(path) = &settings_path
                        && let Err(error) = settings::save_nickname_pending(path, true)
                    {
                        eprintln!("First meeting could not be saved: {error}");
                    }
                }
            }
        }
        if navigation.screen() != Screen::Talk {
            if talk.take().is_some()
                && let Some(voice) = &mut voice
            {
                voice.cancel();
            }
            // 眠る前に話したことの返事は、部屋に戻ってから出す。
            let shown = navigation.screen() == Screen::Main && shows_mic;
            let free = sync.as_ref().is_none_or(inbox_client::Sync::can_send);
            if let Some(voice) = &mut voice
                && (shown || voice.pending().is_none())
                && let Some(update @ (Update::Heard(_) | Update::Reply(_))) = voice.poll(free, now)
            {
                talk = Some(talk::Talk::resume(update, now));
                navigation.show(Screen::Talk);
            }
        }
        if navigation.screen() == Screen::Game {
            let game = game.get_or_insert_with(|| {
                let saved = settings_path.as_deref().map(settings::load_game);
                let seed = wall_time
                    .duration_since(SystemTime::UNIX_EPOCH)
                    .map_or(1, |time| time.subsec_nanos());
                rauna_app::game::View::open(&saved.unwrap_or_default(), seed)
            });
            let leaves = game.update(release, now);
            if let Some(bytes) = game.take_save()
                && let Some(path) = &settings_path
                && let Err(error) = settings::save_game(path, &bytes)
            {
                eprintln!("Game could not be saved: {error}");
            }
            if leaves {
                navigation.show(Screen::Main);
            }
        }
        if navigation.screen() != Screen::Game {
            game = None;
        }
        let wifi = navigation.wifi();
        let current = navigation.screen();
        let show_messages = current == Screen::Messages;
        let messages_opened = show_messages && previous_screen != Screen::Messages;
        let refresh = std::mem::take(&mut lid_was_closed)
            || messages_opened
            || (wifi.enabled() && !previous_wifi);
        let send_finished = sync
            .as_mut()
            .and_then(inbox_client::Sync::poll_send)
            .is_some_and(|result| messages.finish_send(result));
        let update = sync.as_mut().and_then(|sync| {
            let enabled =
                wifi.enabled() && talk.is_none() && !voice.as_ref().is_some_and(Voice::is_busy);
            sync.tick(&mut inbox, enabled, refresh, show_messages)
        });
        if let Some(online) = update {
            sync_online = online;
        }
        let online = sync_online && wifi.enabled();
        if messages_opened {
            messages.reset();
        }
        let mut inbox_input = show_messages
            && previous_screen == Screen::Messages
            && messages.input(&window, release, &inbox, online);
        if let Some(sync) = sync.as_mut()
            && sync.can_send()
            && !voice.as_ref().is_some_and(Voice::is_busy)
            && let Some(request) = messages.take_send(inbox_client::send_key, online)
            && let Err(result) = sync.start_send(request)
        {
            inbox_input |= messages.finish_send(result);
        }
        let flick_changed =
            show_messages && messages.update_flick(if online { message_contact } else { None });
        if current == Screen::Clock && window.is_key_pressed(Key::B, KeyRepeat::No) {
            battery_index = (battery_index + 1) % battery_levels.len();
        }
        let clock = (current == Screen::Clock)
            .then(|| Face::new(Some(wall_time), wifi).with_battery(battery_levels[battery_index]));
        let levels = navigation.levels();
        let committed = navigation.committed_levels();
        if committed != previous_committed || wifi.enabled() != previous_wifi {
            if let Some(path) = &settings_path
                && let Err(error) = settings::save(path, committed, wifi.enabled())
            {
                eprintln!("Settings could not be saved: {error}");
            }
            previous_committed = committed;
            previous_wifi = wifi.enabled();
        }
        if current == Screen::Main {
            match &mut scene {
                MainScene::Room(room) => {
                    room.draw(room_state, Acting::Resting, &mut screen, dt_ms)?;
                }
                MainScene::Model(renderer, clips) => {
                    for (clip, key) in clips.iter().zip([Key::Key1, Key::Key2, Key::Key3]) {
                        if window.is_key_pressed(key, KeyRepeat::No) {
                            renderer.select_clip(*clip);
                        }
                    }
                    let angle = dt_ms * 0.002;
                    let yaw = i32::from(window.is_key_down(Key::Right))
                        - i32::from(window.is_key_down(Key::Left));
                    let pitch = i32::from(window.is_key_down(Key::Up))
                        - i32::from(window.is_key_down(Key::Down));
                    if yaw != 0 || pitch != 0 {
                        renderer.orbit(yaw as f32 * angle, pitch as f32 * angle);
                    }
                    draw_frame(renderer, &mut screen, dt_ms)?;
                }
            }
            if inbox.has_unread() {
                messages::envelope(&mut screen);
            }
            if shows_mic {
                ui::draw_mic(&mut screen);
            }
        } else if current == Screen::Connecting {
            if let Some(frame) = connecting.draw() {
                ui::copy_preview(&frame, &mut screen)?;
            }
        } else if let Some(game) = &mut game {
            if let Some(frame) = game.draw() {
                ui::copy_preview(&frame, &mut screen)?;
            }
        } else if let Some(talk) = &mut talk {
            let shows_room = talk.view.shows_room();
            if shows_room && let MainScene::Room(room) = &mut scene {
                room.draw(room_state, talk.view.acting(), &mut screen, dt_ms)?;
            }
            if let Some(next) = talk.view.draw() {
                talk.overlay = next;
            }
            if shows_room {
                ui::draw_overlay(&talk.overlay, &mut screen);
            } else {
                ui::copy_preview(&talk.overlay, &mut screen)?;
            }
        } else if show_messages {
            if messages_opened
                || inbox_input
                || send_finished
                || flick_changed
                || update == Some(true)
                || online != previous_online
            {
                messages.draw(&mut screen, &mut inbox, online)?;
            }
        } else if current != previous_screen
            || levels != previous_levels
            || wifi.revision() != wifi_revision
            || clock != previous_clock
        {
            if let Some(face) = clock {
                ui::draw_clock(face, &mut screen)?;
            } else {
                ui::draw_preview(current, levels, &wifi.view(), &mut screen)?;
            }
        }
        wifi_revision = wifi.revision();
        previous_screen = current;
        previous_clock = clock;
        previous_levels = levels;
        previous_online = online;
        if let Some(cache) = &mut cache
            && let Err(error) = cache.checkpoint(&inbox, now)
        {
            eprintln!("Inbox cache could not be saved: {error}");
        }

        let brightness = u32::from(levels.get(Level::Brightness));
        if brightness == 100 {
            window.update_with_buffer(&screen, WIDTH, HEIGHT)?;
        } else {
            for (dst, &src) in dimmed.iter_mut().zip(&screen) {
                let r = ((src >> 16) * brightness / 100) << 16;
                let g = (((src >> 8) & 0xff) * brightness / 100) << 8;
                let b = (src & 0xff) * brightness / 100;
                *dst = r | g | b;
            }
            window.update_with_buffer(&dimmed, WIDTH, HEIGHT)?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fox_renders_and_animates_in_the_circular_display() {
        let mut renderer = Renderer::new(&FOX.0).unwrap();
        assert!(renderer.select_clip(0));
        let mut screen = vec![u32::MAX; WIDTH * HEIGHT];

        draw_frame(&mut renderer, &mut screen, 0.0).unwrap();
        assert!(!screen.contains(&u32::MAX));
        assert!(screen.iter().any(|&pixel| pixel != 0));
        for (index, &pixel) in screen.iter().enumerate() {
            if !within_display(index % WIDTH, index / WIDTH) {
                assert_eq!(pixel, 0);
            }
        }

        let first_frame = screen.clone();
        for _ in 0..15 {
            draw_frame(&mut renderer, &mut screen, 33.0).unwrap();
        }
        assert_ne!(screen, first_frame);
    }

    #[test]
    fn rgb565_preserves_primary_colors() {
        assert_eq!(rgb565_to_rgb888(0xf800), 0xff0000);
        assert_eq!(rgb565_to_rgb888(0x07e0), 0x00ff00);
        assert_eq!(rgb565_to_rgb888(0x001f), 0x0000ff);
    }

    #[test]
    fn milna_home_renders_and_animates_in_the_circular_display() {
        let mut screen = vec![0; WIDTH * HEIGHT];
        for clip in MILNA_CLIPS {
            let mut renderer = Renderer::milna_home().unwrap();
            assert!(renderer.select_clip(clip));
            draw_frame(&mut renderer, &mut screen, 0.0).unwrap();
            assert!(screen.iter().any(|&pixel| pixel != 0));
            let first_frame = screen.clone();
            for _ in 0..15 {
                draw_frame(&mut renderer, &mut screen, 33.0).unwrap();
            }
            assert_ne!(screen, first_frame);
        }
    }
}
