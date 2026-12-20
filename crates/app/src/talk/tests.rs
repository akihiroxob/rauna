use super::*;
use crate::{inbox::compose::BACK, ui::Point};

fn at(x: i32, y: i32) -> Release {
    let point = Point { x, y };
    Release {
        start: point,
        end: point,
        tap: true,
        near_tap: true,
    }
}

fn press(Rect(x, y, width, height): Rect) -> Release {
    at((x + width / 2) as i32, (y + height / 2) as i32)
}

fn commands(view: &mut View) -> Vec<Command> {
    std::iter::from_fn(|| view.take_command()).collect()
}

fn sent(now: Instant) -> View {
    let mut view = View::open(true, now);
    view.capture(SAMPLE_RATE, 50);
    view.release(press(SEND), true, now);
    assert_eq!(commands(&mut view), [Command::Record, Command::Send]);
    view
}

#[test]
fn cancel_and_closing_the_lid_discard_the_recording() {
    let now = Instant::now();
    for lid in [false, true] {
        let mut view = View::open(true, now);
        view.capture(SAMPLE_RATE * 4, 50);
        if lid {
            view.lid_closed();
        } else {
            view.release(press(CANCEL), true, now);
        }
        assert_eq!(
            commands(&mut view),
            [
                Command::Record,
                Command::Discard,
                Command::Leave(Screen::Main)
            ]
        );
    }
    // 送信したあとは、蓋を閉じても処理を取り消さない。
    let mut view = sent(now);
    view.lid_closed();
    assert!(commands(&mut view).is_empty());
}

#[test]
fn the_limit_stops_without_sending_and_short_or_offline_audio_is_discarded() {
    let now = Instant::now();
    let mut view = View::open(true, now);
    view.capture(MAX_SAMPLES + 10, 50);
    assert_eq!(view.phase, Phase::Recording { full: true });
    assert_eq!(commands(&mut view), [Command::Record]);
    view.release(press(SEND), false, now);
    assert_eq!(view.phase, Phase::Failed(Failure::Offline));
    assert_eq!(commands(&mut view), [Command::Discard]);

    let mut view = View::open(true, now);
    view.release(press(SEND), true, now);
    assert_eq!(view.phase, Phase::Failed(Failure::TooShort));
    assert_eq!(commands(&mut view), [Command::Record, Command::Discard]);

    let mut view = View::open(false, now);
    assert_eq!(view.phase, Phase::Failed(Failure::Offline));
    for (button, screen) in [
        (art::RECONNECT, Screen::Connecting),
        (art::WIFI_SETTINGS, Screen::Setting(Setting::Wifi)),
        (BACK, Screen::Main),
    ] {
        view.release(press(button), false, now);
        assert_eq!(commands(&mut view), [Command::Leave(screen)]);
    }
}

#[test]
fn send_is_accepted_once_and_waiting_times_out_into_a_check() {
    let now = Instant::now();
    let mut view = sent(now);
    view.release(press(SEND), true, now);
    assert!(commands(&mut view).is_empty());
    view.tick(now + WAIT_LIMIT);
    assert_eq!(view.phase, Phase::Failed(Failure::Timeout));
    view.release(press(CHECK), true, now);
    assert_eq!(commands(&mut view), [Command::Check]);
    // 待っている間も部屋へ戻れる。
    view.release(press(BACK), true, now);
    assert_eq!(commands(&mut view), [Command::Leave(Screen::Main)]);
}

#[test]
fn errors_offer_only_the_actions_that_can_work() {
    let now = Instant::now();
    let mut view = sent(now);
    view.update(Update::Failed(Failure::NoSpeech), now);
    view.release(press(Recovery::Rerecord.rerecord().unwrap()), true, now);
    assert_eq!(commands(&mut view), [Command::Record]);

    let mut view = sent(now);
    view.update(Update::Failed(Failure::Unavailable), now);
    view.release(press(Recovery::Return.leave()), true, now);
    assert_eq!(commands(&mut view), [Command::Leave(Screen::Main)]);
}

#[test]
fn every_reply_line_is_reachable_and_the_bubble_has_no_microphone() {
    let now = Instant::now();
    let mut view = sent(now);
    let reply = "朝はリンゴを食べたよ。".repeat(11);
    view.update(Update::Received, now);
    view.update(Update::Heard("今日なにしてたの？".into()), now);
    assert!(view.shows_room());
    view.update(Update::Reply(reply.clone()), now);
    // 確定した返答を、遅れて届いた状態で上書きしない。
    view.update(Update::Received, now);
    let mut read = String::new();
    loop {
        let Phase::Reply { lines, page } = &view.phase else {
            panic!("Reply was replaced");
        };
        let (page, pages) = (*page, lines.len().div_ceil(LINES_PER_PAGE));
        read += &lines[page_lines(lines, page)].concat();
        if page + 1 == pages {
            break;
        }
        assert!(commands(&mut view).is_empty());
        view.release(at(NEXT.x, NEXT.y), true, now);
    }
    assert_eq!(read, reply);
    let page = |view: &View| match view.phase {
        Phase::Reply { page, .. } => page,
        _ => panic!("Reply was replaced"),
    };
    let last = page(&view);
    view.release(at(PREVIOUS.x, PREVIOUS.y), true, now);
    assert_eq!(page(&view), last - 1);
    view.release(at(NEXT.x, NEXT.y), true, now);
    assert_eq!(page(&view), last);
    for elsewhere in [at(art::MIC.x, art::MIC.y), press(BACK)] {
        view.release(elsewhere, true, now);
        assert!(commands(&mut view).is_empty());
    }
    // 最後のページでは、次へ進む矢印の場所で閉じる。
    view.release(at(NEXT.x, NEXT.y), true, now);
    assert_eq!(commands(&mut view), [Command::Leave(Screen::Main)]);
}

#[test]
fn the_device_stays_awake_only_while_recording_or_waiting() {
    let now = Instant::now();
    let mut view = View::open(true, now);
    assert!(view.keeps_awake());
    view.capture(MAX_SAMPLES, 50);
    assert!(!view.keeps_awake());

    let mut view = sent(now);
    assert!(view.keeps_awake());
    for (update, awake) in [
        (Update::Received, true),
        (Update::Heard("今日なにしてたの？".into()), true),
        (Update::Reply("本を読んだよ。".into()), false),
    ] {
        view.update(update, now);
        assert_eq!(view.keeps_awake(), awake);
    }
    assert!(!View::open(false, now).keeps_awake());
}

#[test]
fn a_reply_to_words_sent_before_sleeping_opens_without_recording() {
    let now = Instant::now();
    let mut view = View::resume(Update::Heard("今日なにしてたの？".into()), now);
    assert!(view.is_waiting() && view.shows_room());
    assert!(commands(&mut view).is_empty());
    view.update(Update::Reply("本を読んだよ。".into()), now);
    assert!(!view.is_waiting() && view.shows_room());

    let mut view = View::resume(Update::Reply("本を読んだよ。".into()), now);
    assert!(matches!(view.phase, Phase::Reply { .. }));
    view.release(at(NEXT.x, NEXT.y), true, now);
    assert_eq!(commands(&mut view), [Command::Leave(Screen::Main)]);
}

#[test]
fn milna_speaks_first_one_thought_per_page() {
    let now = Instant::now();
    let words = crate::meeting::WORDS;
    let mut view = View::speak(&words, now);
    assert!(commands(&mut view).is_empty());
    let Phase::Reply { lines, .. } = &view.phase else {
        panic!("Milna is not speaking");
    };
    for (page, words) in words.iter().enumerate() {
        // 改行は本文のとおりで、幅に合わせた折り返しは起きない。
        let shown = lines[page_lines(lines, page)].join("\n");
        assert_eq!(shown.trim_end(), *words);
    }
    for _ in 1..words.len() {
        assert!(view.shows_room() && view.acting() == Acting::Talking);
        assert!(view.draw().is_some());
        view.release(at(NEXT.x, NEXT.y), false, now);
        assert!(commands(&mut view).is_empty());
    }
    view.release(at(NEXT.x, NEXT.y), false, now);
    assert_eq!(commands(&mut view), [Command::Leave(Screen::Main)]);
}

#[test]
fn milna_thinks_then_talks_until_each_page_is_read() {
    let now = Instant::now();
    let mut view = sent(now);
    assert_eq!(view.acting(), Acting::Resting);
    view.update(Update::Heard("今日なにしてたの？".into()), now);
    assert_eq!(view.acting(), Acting::Thinking);
    view.update(Update::Reply("朝はリンゴを食べたよ。".repeat(8)), now);
    view.tick(now);
    assert_eq!(view.acting(), Acting::Talking);
    let read = now + Duration::from_secs(20);
    view.tick(read);
    assert_eq!(view.acting(), Acting::Attending);
    view.release(at(NEXT.x, NEXT.y), true, read);
    view.tick(read + Duration::from_secs(1));
    assert_eq!(view.acting(), Acting::Talking);
}

#[test]
fn every_screen_stays_inside_the_circle() {
    let now = Instant::now();
    let mut screens = Vec::new();
    let mut view = View::open(true, now);
    view.capture(MAX_SAMPLES, 100);
    screens.push(view.draw().unwrap());
    let mut view = sent(now);
    for update in [
        Update::Received,
        Update::Heard("あ".repeat(60)),
        Update::Reply("長い返答の表示を確かめる。".repeat(10)),
    ] {
        screens.push(view.draw().unwrap());
        assert!(view.draw().is_none());
        view.update(update, now);
    }
    screens.push(view.draw().unwrap());
    for failure in [
        Failure::Offline,
        Failure::Microphone,
        Failure::TooShort,
        Failure::NoSpeech,
        Failure::Network,
        Failure::Timeout,
        Failure::Unavailable,
    ] {
        view.enter(Phase::Failed(failure), now);
        screens.push(view.draw().unwrap());
    }
    for screen in screens {
        for index in 0..SIZE * SIZE {
            let point = Point {
                x: (index % SIZE) as i32,
                y: (index / SIZE) as i32,
            };
            if !point.inside_display() {
                let color = overlay_pixel(&screen, index % SIZE, index / SIZE);
                assert!(matches!(color, None | Some(0)), "{}, {}", point.x, point.y);
            }
        }
    }
}

#[test]
fn demo_reaches_a_reply() {
    let now = Instant::now();
    let mut view = sent(now);
    let mut demo = DemoReply::new(now);
    assert_eq!(demo.poll(now), None);
    while let Some(update) = demo.poll(now + Duration::from_secs(9)) {
        view.update(update, now);
    }
    assert!(matches!(view.phase, Phase::Reply { .. }));
}
