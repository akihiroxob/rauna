mod compose;

use minifb::{Key, KeyRepeat, Window};
use rauna_app::inbox::{
    Change, Contact, Inbox, Message,
    compose::{Compose, Edit, Rect},
};
use rauna_app::ui::{Point, Release};
use rauna_renderer::{HEIGHT, WIDTH};
use std::time::{SystemTime, UNIX_EPOCH};

const INK: u32 = 0xf3e4c3;
const MUTED: u32 = 0xb4ccbd;
const GOLD: u32 = 0xf3ca79;
const CARD: u32 = 0x344f43;
const PAGE_SIZE: usize = 3;
const THREAD_TOP: usize = 115;
const THREAD_BOTTOM: usize = 349;
const RECEIVED: u32 = 0x3b5547;
const RECEIVED_INK: u32 = 0xedf1e8;
const SENT: u32 = 0xc8b58a;
const SENT_INK: u32 = 0x192e25;
const TIMESTAMP: u32 = 0x9eb5a5;
const SEND_BUTTON: Rect = Rect(112, 368, 242, 45);

#[derive(Default)]
pub struct View {
    page: usize,
    contact: Option<String>,
    scroll: Option<usize>,
    max_scroll: usize,
    demo: bool,
    compose: Option<Compose>,
    sent: Vec<Message>,
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::*;

    #[test]
    fn viewing_a_message_and_receiving_an_unsend_updates_unread_and_pixels() {
        let mut inbox = demo_inbox();
        let mut pixels = vec![0; WIDTH * HEIGHT];
        let mut view = View::default();
        view.draw(&mut pixels, &mut inbox, true).unwrap();
        assert_eq!(pixels[159 * WIDTH + 351], GOLD);
        view.contact = Some("demo-mama".into());
        view.draw(&mut pixels, &mut inbox, true).unwrap();
        assert!(!inbox.is_unread("2"));
        assert!(!inbox.is_unread("1"));
        assert!(inbox.has_unread());
        assert!(pixels[THREAD_TOP * WIDTH..THREAD_BOTTOM * WIDTH].contains(&RECEIVED_INK));
        let previous = pixels.clone();

        inbox.apply(inbox.contacts.clone(), vec![Change::Deleted("2".into())], 4);
        view.draw(&mut pixels, &mut inbox, false).unwrap();
        assert!(!inbox.is_unread("1"));
        assert_ne!(pixels, previous);
        for (i, &pixel) in pixels.iter().enumerate() {
            if !crate::within_display(i % WIDTH, i / WIDTH) {
                assert_eq!(pixel, 0);
            }
        }
    }

    #[test]
    fn demo_uses_both_bubble_colors_and_removes_send_when_offline() {
        let mut inbox = demo_inbox();
        let mut pixels = vec![0; WIDTH * HEIGHT];
        let mut view = View::new(true);
        assert!(view.tap(Point { x: 200, y: 150 }, &inbox));
        view.draw(&mut pixels, &mut inbox, true).unwrap();
        assert_eq!(pixels[130 * WIDTH + 100], RECEIVED);
        assert_eq!(pixels[210 * WIDTH + 370], SENT);
        assert_eq!(pixels[390 * WIDTH + 124], SENT);
        assert_eq!(timestamp(jst_demo_time(7, 32)), "07:32");

        view.draw(&mut pixels, &mut inbox, false).unwrap();
        assert_ne!(pixels[390 * WIDTH + 124], SENT);
        assert_eq!(pixels[210 * WIDTH + 370], SENT);
        assert!(view.tap(Point { x: 28, y: 233 }, &inbox));
        assert!(view.contact.is_none());
    }

    #[test]
    fn scrolling_shows_older_bubbles_and_marks_only_visible_messages_read() {
        let mut inbox = demo_inbox();
        inbox.apply(
            inbox.contacts.clone(),
            vec![Change::Created(Message {
                id: "4".into(),
                contact_id: "demo-mama".into(),
                text: "折り返しを確認します。\n".repeat(35),
                occurred_at_ms: jst_demo_time(9, 0),
            })],
            4,
        );
        let mut pixels = vec![0; WIDTH * HEIGHT];
        let mut view = View::default();
        assert!(view.tap(Point { x: 200, y: 150 }, &inbox));
        view.draw(&mut pixels, &mut inbox, true).unwrap();
        assert!(view.max_scroll > 200);
        assert!(!inbox.is_unread("4"));
        assert!(inbox.is_unread("1"));
        assert!(view.scroll_by(-(view.max_scroll as isize)));
        view.draw(&mut pixels, &mut inbox, true).unwrap();
        assert!(!inbox.is_unread("1"));
        assert_eq!(view.scroll, Some(0));
    }

    #[test]
    fn demo_flick_composes_and_only_explicit_confirmation_sends() {
        let mut inbox = demo_inbox();
        let mut view = View::new(true);
        let press = |x, y| Release {
            start: Point { x, y },
            end: Point { x, y },
            tap: true,
            near_tap: true,
        };
        assert!(view.pointer(press(200, 150), &inbox, true));
        assert!(!view.pointer(press(230, 390), &inbox, false));
        assert!(view.pointer(press(230, 390), &inbox, true));
        assert!(!view.edit(press(300, 385)));

        let start = Point { x: 130, y: 200 };
        let end = Point { x: 130, y: 181 };
        assert!(view.update_flick(Some((start, start))));
        let mut pixels = vec![0; WIDTH * HEIGHT];
        view.draw(&mut pixels, &mut inbox, true).unwrap();
        let top_tile = 120 * WIDTH + 112;
        assert_ne!(pixels[top_tile], SENT);
        assert!(view.update_flick(Some((start, end))));
        view.draw(&mut pixels, &mut inbox, true).unwrap();
        assert_eq!(pixels[top_tile], SENT);
        assert!(view.edit(Release {
            start,
            end,
            tap: false,
            near_tap: true,
        }));
        assert!(view.update_flick(None));
        view.draw(&mut pixels, &mut inbox, true).unwrap();
        assert_ne!(pixels[top_tile], SENT);
        assert!(view.edit(press(130, 330)));
        assert!(view.edit(press(130, 330)));
        assert!(!view.edit(press(300, 385)));
        assert!(view.edit(press(150, 385)));
        assert!(view.edit(press(230, 170)));
        assert!(view.edit(press(300, 385)));
        assert!(view.sent.is_empty());
        assert!(view.edit(press(145, 390)));
        assert!(view.edit(press(230, 198)));
        assert!(view.edit(press(420, 225)));
        assert!(view.edit(press(300, 385)));
        assert!(view.edit(press(300, 390)));
        assert_eq!(view.sent[0].text, "ゔ");
        assert_eq!(view.sent[0].contact_id, "demo-mama");
        assert!(view.compose.is_none());
        view.reset();
        assert_eq!(view.sent.len(), 1);
    }
}

impl View {
    pub fn reset(&mut self) {
        *self = Self {
            demo: self.demo,
            sent: std::mem::take(&mut self.sent),
            ..Self::default()
        };
    }

    pub fn new(demo: bool) -> Self {
        Self {
            demo,
            ..Self::default()
        }
    }

    pub fn is_detail(&self) -> bool {
        self.contact.is_some()
    }

    pub fn update_flick(&mut self, contact: Option<(Point, Point)>) -> bool {
        self.compose
            .as_mut()
            .is_some_and(|compose| compose.update_flick(contact))
    }

    pub fn input(
        &mut self,
        window: &Window,
        release: Option<Release>,
        inbox: &Inbox,
        online: bool,
    ) -> bool {
        if self.compose.is_some() {
            if !online {
                self.compose = None;
                return true;
            }
            return release.is_some_and(|release| self.edit(release));
        }
        let mut changed = release.is_some_and(|release| self.pointer(release, inbox, online));
        if self.contact.is_some() {
            if let Some((_, delta)) = window.get_scroll_wheel() {
                changed |= self.scroll_by((-delta * 24.0).round() as isize);
            }
            for (key, amount) in [(Key::Up, -48), (Key::Down, 48)] {
                if window.is_key_pressed(key, KeyRepeat::Yes) {
                    changed |= self.scroll_by(amount);
                }
            }
            if window.is_key_pressed(Key::End, KeyRepeat::No) {
                changed |= self.scroll_by(self.max_scroll as isize);
            }
        } else {
            if window.is_key_pressed(Key::Left, KeyRepeat::No) {
                changed |= self.step(inbox, -1);
            }
            if window.is_key_pressed(Key::Right, KeyRepeat::No) {
                changed |= self.step(inbox, 1);
            }
        }
        changed
    }

    fn pointer(&mut self, release: Release, inbox: &Inbox, online: bool) -> bool {
        if self.demo
            && online
            && self.contact.is_some()
            && release.tap
            && SEND_BUTTON.contains(release.start)
            && SEND_BUTTON.contains(release.end)
        {
            self.compose = Some(Compose::default());
            true
        } else {
            release.tap && self.tap(release.end, inbox)
        }
    }

    fn edit(&mut self, release: Release) -> bool {
        match self.compose.as_mut().unwrap().input(release) {
            Edit::Unchanged => false,
            Edit::Changed => true,
            Edit::Convert(request) => {
                // デモでは端末内で候補を返す。通信処理はここに接続する。
                let candidates = rauna_app::inbox::compose::demo_candidates(&request.reading);
                self.compose
                    .as_mut()
                    .unwrap()
                    .resolve(request.id, candidates)
            }
            Edit::Back => {
                self.compose = None;
                true
            }
            Edit::Sent(text) => {
                let time = SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .unwrap_or_default();
                self.sent.push(Message {
                    id: format!("demo-sent-{}", self.sent.len()),
                    contact_id: self.contact.as_ref().unwrap().clone(),
                    text,
                    occurred_at_ms: time.as_millis() as i64,
                });
                self.scroll = None;
                self.compose = None;
                true
            }
        }
    }

    fn tap(&mut self, Point { x, y }: Point, inbox: &Inbox) -> bool {
        if self.contact.is_some() {
            if rauna_app::inbox::compose::BACK.contains(Point { x, y }) {
                self.contact = None;
                return true;
            }
            return false;
        }
        if (351..399).contains(&y) {
            if (108..168).contains(&x) {
                return self.step(inbox, -1);
            }
            if (298..358).contains(&x) {
                return self.step(inbox, 1);
            }
        }
        if (82..384).contains(&x) && (132..324).contains(&y) {
            let position = (y as usize - 132) / 64;
            let row_y = 132 + position * 64;
            if (y as usize) < row_y + 54
                && let Some(contact) = inbox.contacts.get(self.page * PAGE_SIZE + position)
            {
                self.contact = Some(contact.id.clone());
                self.scroll = None;
                self.max_scroll = 0;
                return true;
            }
        }
        false
    }

    fn scroll_by(&mut self, delta: isize) -> bool {
        let current = self.scroll.unwrap_or(self.max_scroll);
        let next = current.saturating_add_signed(delta).min(self.max_scroll);
        self.scroll = (next < self.max_scroll).then_some(next);
        next != current
    }

    fn step(&mut self, inbox: &Inbox, delta: isize) -> bool {
        if let Some(new) = self.page.checked_add_signed(delta)
            && new < inbox.contacts.len().div_ceil(PAGE_SIZE)
        {
            self.page = new;
            return true;
        }
        false
    }

    pub fn draw(
        &mut self,
        pixels: &mut [u32],
        inbox: &mut Inbox,
        online: bool,
    ) -> Result<(), &'static str> {
        if !online && inbox.contacts.is_empty() {
            return crate::ui::draw_preview(
                rauna_app::ui::Screen::Messages,
                Default::default(),
                &rauna_app::wifi::Wifi::default().view(),
                pixels,
            );
        }

        if let Some(id) = &self.contact {
            if let Some(contact) = inbox.contacts.iter().find(|contact| &contact.id == id) {
                if let Some(compose) = &self.compose {
                    background(
                        pixels,
                        include_bytes!("../../assets/ui/messages_thread.rgb565.zlib"),
                    )?;
                    compose::draw(compose, pixels, &contact.name);
                    return Ok(());
                }
                return self.draw_thread(
                    pixels,
                    inbox,
                    contact.id.clone(),
                    &contact.name.clone(),
                    online,
                );
            }
            self.reset();
        }

        background(
            pixels,
            include_bytes!("../../assets/ui/messages_inbox.rgb565.zlib"),
        )?;
        if !online {
            text(
                pixels,
                Rect(95, 99, 276, 26),
                "通信できません",
                15.0,
                MUTED,
                true,
            );
        }
        self.page = self
            .page
            .min(inbox.contacts.len().saturating_sub(1) / PAGE_SIZE);
        if inbox.contacts.is_empty() {
            text(
                pixels,
                Rect(88, 211, 290, 31),
                "連絡先はまだありません",
                20.0,
                MUTED,
                true,
            );
        }
        for (index, contact) in inbox
            .contacts
            .iter()
            .skip(self.page * PAGE_SIZE)
            .take(PAGE_SIZE)
            .enumerate()
        {
            let y = 132 + index * 64;
            card(pixels, Rect(82, y, 302, 54), CARD);
            text(
                pixels,
                Rect(104, y + 12, 224, 34),
                &contact.name,
                22.0,
                INK,
                false,
            );
            let unread = inbox
                .messages(&contact.id)
                .iter()
                .any(|m| inbox.is_unread(&m.id));
            if unread {
                card(pixels, Rect(346, y + 22, 11, 11), GOLD);
            } else {
                text(pixels, Rect(340, y + 14, 24, 30), "›", 21.0, MUTED, true);
            }
        }
        pager(pixels, self.page, inbox.contacts.len().div_ceil(PAGE_SIZE));
        Ok(())
    }

    fn draw_thread(
        &mut self,
        pixels: &mut [u32],
        inbox: &mut Inbox,
        contact_id: String,
        name: &str,
        online: bool,
    ) -> Result<(), &'static str> {
        let backdrop = if online {
            include_bytes!("../../assets/ui/messages_thread.rgb565.zlib").as_slice()
        } else {
            include_bytes!("../../assets/ui/messages_thread_offline.rgb565.zlib").as_slice()
        };
        background(pixels, backdrop)?;
        text(pixels, Rect(123, 50, 220, 35), name, 24.0, 0xeddfb9, true);

        let messages = inbox.messages(&contact_id);
        let mut bubbles: Vec<_> = messages
            .iter()
            .rev()
            .map(|message| Bubble::received(message))
            .collect();
        if self.demo && contact_id == "demo-mama" {
            bubbles.insert(bubbles.len().min(1), Bubble::demo_reply());
        }
        bubbles.extend(
            self.sent
                .iter()
                .filter(|message| message.contact_id == contact_id)
                .map(Bubble::sent),
        );
        let mut y = THREAD_TOP;
        let layout: Vec<_> = bubbles
            .into_iter()
            .map(|bubble| {
                let (width, height) = measure(bubble.body, 264);
                let width = if self.demo && contact_id == "demo-mama" {
                    match bubble.id {
                        Some("1") => 165,
                        Some("2") => 255,
                        None => 160,
                        _ => (width + 32).clamp(165, 296),
                    }
                } else {
                    (width + 32).clamp(165, 296)
                };
                let height = (height + 20).max(48);
                let x = if bubble.sent { 381 - width } else { 85 };
                let bounds = Rect(x, y, width, height);
                y += height + 32;
                (bubble, bounds)
            })
            .collect();
        self.max_scroll = y.saturating_sub(12 + THREAD_BOTTOM);
        let offset = self.scroll.unwrap_or(self.max_scroll).min(self.max_scroll);
        if offset == self.max_scroll {
            self.scroll = None;
        }

        let mut read = Vec::new();
        for (bubble, Rect(x, y, width, height)) in layout {
            if y + height + 20 <= THREAD_TOP + offset || y >= THREAD_BOTTOM + offset {
                continue;
            }
            let clip = THREAD_TOP..THREAD_BOTTOM;
            let (fill, ink) = if bubble.sent {
                (SENT, SENT_INK)
            } else {
                (RECEIVED, RECEIVED_INK)
            };
            rounded(
                pixels,
                Rect(x, y, width, height),
                13,
                fill,
                offset,
                clip.clone(),
            );
            draw_text(
                pixels,
                Rect(x + 16, y + 10, width - 32, height - 16),
                bubble.body,
                19.0,
                ink,
                TextFlow::Thread { offset },
            );
            let time_x = if bubble.sent { x + width - 33 } else { x + 2 };
            draw_text(
                pixels,
                Rect(time_x, y + height + 3, 50, 18),
                &timestamp(bubble.time),
                12.0,
                TIMESTAMP,
                TextFlow::Thread { offset },
            );
            if !bubble.sent
                && let Some(id) = bubble.id
                && (y + 10).max(THREAD_TOP + offset) + 12
                    <= (y + height - 6).min(THREAD_BOTTOM + offset)
            {
                read.push(id.to_owned());
            }
        }
        if messages.is_empty()
            && !self
                .sent
                .iter()
                .any(|message| message.contact_id == contact_id)
        {
            text(
                pixels,
                Rect(90, 225, 286, 30),
                "メッセージはまだありません",
                18.0,
                MUTED,
                true,
            );
        }
        for id in read {
            inbox.mark_read(&id);
        }

        if online {
            let fill = if self.demo { SENT } else { 0x81775e };
            rounded(pixels, SEND_BUTTON, 22, fill, 0, 0..HEIGHT);
            text(
                pixels,
                Rect(112, 378, 242, 30),
                "メッセージを送る",
                20.0,
                SENT_INK,
                true,
            );
        }
        Ok(())
    }
}

fn background(pixels: &mut [u32], asset: &[u8]) -> Result<(), &'static str> {
    let frame = miniz_oxide::inflate::decompress_to_vec_zlib_with_limit(asset, WIDTH * HEIGHT * 2)
        .map_err(|_| "Failed to decode the messages background")?;
    crate::ui::copy_preview(&frame, pixels)
}

struct Bubble<'a> {
    id: Option<&'a str>,
    body: &'a str,
    time: i64,
    sent: bool,
}

impl<'a> Bubble<'a> {
    fn sent(message: &'a Message) -> Self {
        Self {
            id: Some(&message.id),
            body: &message.text,
            time: message.occurred_at_ms,
            sent: true,
        }
    }
    fn received(message: &'a Message) -> Self {
        Self {
            id: Some(&message.id),
            body: &message.text,
            time: message.occurred_at_ms,
            sent: false,
        }
    }

    fn demo_reply() -> Self {
        Self {
            id: None,
            body: "おはよう！",
            time: jst_demo_time(7, 31),
            sent: true,
        }
    }
}

fn timestamp(ms: i64) -> String {
    let minute = (ms.div_euclid(60_000) + 9 * 60).rem_euclid(24 * 60);
    format!("{:02}:{:02}", minute / 60, minute % 60)
}

fn jst_demo_time(hour: i64, minute: i64) -> i64 {
    ((hour - 9) * 60 + minute) * 60_000
}

pub fn demo_inbox() -> Inbox {
    let mut inbox = Inbox::default();
    let contacts = [("demo-mama", "ママ"), ("demo-papa", "パパ")]
        .into_iter()
        .map(|(id, name)| Contact {
            id: id.into(),
            name: name.into(),
        })
        .collect();
    let changes = [
        ("1", "demo-mama", "おはよう！", jst_demo_time(7, 30)),
        ("2", "demo-mama", "今日も楽しんでね", jst_demo_time(7, 32)),
        (
            "3",
            "demo-papa",
            "土曜日に公園へ行こうね。",
            jst_demo_time(8, 0),
        ),
    ]
    .into_iter()
    .map(|(id, contact, body, time)| {
        Change::Created(Message {
            id: id.into(),
            contact_id: contact.into(),
            text: body.into(),
            occurred_at_ms: time,
        })
    })
    .collect();
    inbox.apply(contacts, changes, 3);
    inbox
}

fn rounded(
    pixels: &mut [u32],
    Rect(x, y, w, h): Rect,
    radius: usize,
    color: u32,
    offset: usize,
    clip: std::ops::Range<usize>,
) {
    let radius = radius.min(w / 2).min(h / 2) as f64;
    let first = y.max(clip.start + offset);
    let last = (y + h).min(clip.end + offset);
    for source in first..last {
        let row = source - y;
        let edge = row.min(h - 1 - row) as f64 + 0.5;
        let rise = (radius - edge).max(0.0);
        let inset = (radius - (radius * radius - rise * rise).sqrt()).round() as usize;
        let start = (source - offset) * WIDTH + x;
        pixels[start + inset..start + w - inset].fill(color);
    }
}

pub fn envelope(pixels: &mut [u32]) {
    use rauna_app::inbox::bitmap::{ENVELOPE_COLUMNS, ENVELOPE_ROWS, envelope_pixel};
    for y in ENVELOPE_ROWS {
        for x in ENVELOPE_COLUMNS {
            if let Some(color) = envelope_pixel(x, y) {
                pixels[y * WIDTH + x] = crate::rgb565_to_rgb888(color);
            }
        }
    }
}

fn card(pixels: &mut [u32], Rect(x, y, w, h): Rect, color: u32) {
    for row in 0..h {
        let corner = [6, 4, 2, 1];
        let inset = corner
            .get(row.min(h - 1 - row))
            .copied()
            .unwrap_or(0)
            .min((w - 1) / 2);
        pixels[(y + row) * WIDTH + x + inset..(y + row) * WIDTH + x + w - inset].fill(color);
    }
}

fn pager(pixels: &mut [u32], index: usize, count: usize) {
    if count <= 1 {
        return;
    }
    if index > 0 {
        card(pixels, Rect(112, 352, 52, 44), CARD);
        text(pixels, Rect(112, 357, 52, 34), "‹", 26.0, INK, true);
    }
    if index + 1 < count {
        card(pixels, Rect(302, 352, 52, 44), CARD);
        text(pixels, Rect(302, 357, 52, 34), "›", 26.0, INK, true);
    }
    text(
        pixels,
        Rect(179, 362, 108, 30),
        &format!("{} / {count}", index + 1),
        17.0,
        MUTED,
        true,
    );
}

fn text(pixels: &mut [u32], rect: Rect, value: &str, size: f64, color: u32, centered: bool) {
    draw_text(
        pixels,
        rect,
        value,
        size,
        color,
        TextFlow::Label { centered },
    );
}

enum TextFlow {
    Label { centered: bool },
    Thread { offset: usize },
}

#[cfg(target_os = "macos")]
fn measure(text: &str, max_width: usize) -> (usize, usize) {
    unsafe extern "C" {
        fn rauna_measure_message(
            text: *const u8,
            length: usize,
            max_width: f64,
            width: *mut usize,
            height: *mut usize,
        );
    }
    let (mut width, mut height) = (0, 0);
    unsafe {
        rauna_measure_message(
            text.as_ptr(),
            text.len(),
            max_width as f64,
            &mut width,
            &mut height,
        )
    };
    (width, height)
}

#[cfg(target_os = "macos")]
fn draw_text(
    pixels: &mut [u32],
    Rect(x, y, w, h): Rect,
    value: &str,
    size: f64,
    color: u32,
    flow: TextFlow,
) {
    unsafe extern "C" {
        fn rauna_message_text(
            pixels: *mut u32,
            size: usize,
            text: *const u8,
            length: usize,
            x: f64,
            y: f64,
            width: f64,
            height: f64,
            clip_top: f64,
            clip_bottom: f64,
            font_size: f64,
            color: u32,
            centered: bool,
            wrap: bool,
        );
    }
    assert_eq!(pixels.len(), WIDTH * HEIGHT);
    let (centered, wrap, offset, top, bottom) = match flow {
        TextFlow::Label { centered } => (centered, false, 0, 0, HEIGHT),
        TextFlow::Thread { offset } => (false, true, offset, THREAD_TOP, THREAD_BOTTOM),
    };
    let first = y.saturating_sub(offset).max(top);
    let last = (y + h).saturating_sub(offset).min(bottom);
    if first >= last {
        return;
    }
    unsafe {
        rauna_message_text(
            pixels.as_mut_ptr(),
            WIDTH,
            value.as_ptr(),
            value.len(),
            x as f64,
            y as f64 - offset as f64,
            w as f64,
            h as f64,
            top as f64,
            bottom as f64,
            size,
            color,
            centered,
            wrap,
        );
    }
    for row in first..last {
        for pixel in &mut pixels[row * WIDTH + x..row * WIDTH + x + w] {
            *pixel &= 0x00ff_ffff;
        }
    }
}

#[cfg(not(target_os = "macos"))]
fn measure(text: &str, max_width: usize) -> (usize, usize) {
    let columns = (max_width / 12).max(1);
    let mut width = 0;
    let mut rows = 0;
    for line in text.split('\n') {
        let length = line.chars().count();
        width = width.max(length.min(columns));
        rows += length.div_ceil(columns).max(1);
    }
    (width * 12, rows * 22)
}

#[cfg(not(target_os = "macos"))]
fn draw_text(
    pixels: &mut [u32],
    Rect(x, y, w, h): Rect,
    value: &str,
    _size: f64,
    color: u32,
    flow: TextFlow,
) {
    const GLYPHS: &[u8] = include_bytes!("../../assets/ui/ssid-glyphs.bin");
    let columns = (w / 12).max(1);
    let (centered, offset, top, bottom, lines) = match flow {
        TextFlow::Label { centered } => (
            centered,
            0,
            0,
            HEIGHT,
            vec![value.chars().take(columns).collect()],
        ),
        TextFlow::Thread { offset } => (
            false,
            offset,
            THREAD_TOP,
            THREAD_BOTTOM,
            value
                .split('\n')
                .flat_map(|line| {
                    let chars: Vec<_> = line.chars().collect();
                    if chars.is_empty() {
                        vec![Vec::new()]
                    } else {
                        chars.chunks(columns).map(<[char]>::to_vec).collect()
                    }
                })
                .collect(),
        ),
    };
    for (row, line) in lines.iter().take(h.div_ceil(22)).enumerate() {
        let left = if centered {
            (w - line.len() * 12) / 2
        } else {
            0
        };
        for (index, &character) in line.iter().enumerate() {
            let code = if (' '..='~').contains(&character) {
                character as usize
            } else {
                '?' as usize
            };
            let start = (code - ' ' as usize) * 12 * 22;
            for (i, &alpha) in GLYPHS[start..start + 12 * 22].iter().enumerate() {
                let logical_y = row * 22 + i / 12;
                if logical_y < h
                    && let Some(screen_y) = (y + logical_y).checked_sub(offset)
                    && (top..bottom).contains(&screen_y)
                    && alpha >= 16
                {
                    pixels[screen_y * WIDTH + x + left + index * 12 + i % 12] = color;
                }
            }
        }
    }
}
