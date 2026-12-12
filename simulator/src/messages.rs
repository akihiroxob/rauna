use minifb::{Key, KeyRepeat, Window};
use rauna_app::inbox::{Change, Contact, Inbox, Message};
use rauna_app::ui::Point;
use rauna_renderer::{HEIGHT, WIDTH};

const INK: u32 = 0xf3e4c3;
const MUTED: u32 = 0xb4ccbd;
const GOLD: u32 = 0xf3ca79;
const CARD: u32 = 0x344f43;
const PAGE_SIZE: usize = 3;

#[derive(Default)]
pub struct View {
    page: usize,
    contact: Option<String>,
    message: Option<String>,
    scroll: f64,
    max_scroll: f64,
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::*;

    #[test]
    fn viewing_a_message_and_receiving_an_unsend_updates_unread_and_pixels() {
        let mut inbox = demo();
        let mut pixels = vec![0; WIDTH * HEIGHT];
        let mut view = View::default();
        view.draw(&mut pixels, &mut inbox, true).unwrap();
        assert_eq!(pixels[159 * WIDTH + 351], GOLD);
        view.contact = Some("demo-mama".into());
        view.draw(&mut pixels, &mut inbox, true).unwrap();
        assert!(!inbox.is_unread("2"));
        assert!(inbox.is_unread("1"));
        assert!(inbox.has_unread());
        assert!(pixels[188 * WIDTH..330 * WIDTH].contains(&INK));
        let previous = pixels.clone();

        inbox.apply(inbox.contacts.clone(), vec![Change::Deleted("2".into())], 4);
        view.draw(&mut pixels, &mut inbox, false).unwrap();
        assert!(!inbox.is_unread("1"));
        assert_eq!(view.message.as_deref(), Some("1"));
        assert_ne!(pixels, previous);
        for (i, &pixel) in pixels.iter().enumerate() {
            if !crate::within_display(i % WIDTH, i / WIDTH) {
                assert_eq!(pixel, 0);
            }
        }
    }
}

impl View {
    pub fn reset(&mut self) {
        *self = Self::default();
    }

    pub fn input(&mut self, window: &Window, click: Option<Point>, inbox: &mut Inbox) -> bool {
        let mut changed = false;
        if let Some(point) = click {
            if self.contact.is_some()
                && (91..145).contains(&point.x)
                && (57..100).contains(&point.y)
            {
                self.contact = None;
                self.message = None;
                changed = true;
            } else if (351..399).contains(&point.y) {
                if (108..168).contains(&point.x) {
                    changed = self.step(inbox, -1);
                } else if (298..358).contains(&point.x) {
                    changed = self.step(inbox, 1);
                }
            } else if self.contact.is_none()
                && (82..384).contains(&point.x)
                && (132..324).contains(&point.y)
            {
                let position = (point.y as usize - 132) / 64;
                let row_y = 132 + position * 64;
                if (point.y as usize) < row_y + 54
                    && let Some(contact) = inbox.contacts.get(self.page * PAGE_SIZE + position)
                {
                    self.contact = Some(contact.id.clone());
                    self.message = None;
                    self.scroll = 0.0;
                    changed = true;
                }
            }
        }
        if window.is_key_pressed(Key::Left, KeyRepeat::No) {
            changed |= self.step(inbox, -1);
        }
        if window.is_key_pressed(Key::Right, KeyRepeat::No) {
            changed |= self.step(inbox, 1);
        }
        if self.contact.is_some()
            && let Some((_, delta)) = window.get_scroll_wheel()
        {
            let scroll = (self.scroll - f64::from(delta) * 18.0).clamp(0.0, self.max_scroll);
            changed |= self.scroll != scroll;
            self.scroll = scroll;
        }
        changed
    }

    fn step(&mut self, inbox: &Inbox, delta: isize) -> bool {
        if let Some(contact) = &self.contact {
            let messages = inbox.messages(contact);
            let index = message_position(&messages, self.message.as_deref());
            if let Some(message) = index
                .checked_add_signed(delta)
                .and_then(|new| messages.get(new))
            {
                self.message = Some(message.id.clone());
                self.scroll = 0.0;
                return true;
            }
        } else if let Some(new) = self.page.checked_add_signed(delta)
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

        use miniz_oxide::inflate::decompress_to_vec_zlib_with_limit;
        let backdrop = include_bytes!("../../assets/ui/messages_inbox.rgb565.zlib");
        let frame = decompress_to_vec_zlib_with_limit(backdrop, WIDTH * HEIGHT * 2)
            .map_err(|_| "Failed to decode the messages background")?;
        crate::ui::copy_preview(&frame, pixels)?;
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

        if let Some(id) = &self.contact {
            if let Some(contact) = inbox.contacts.iter().find(|contact| &contact.id == id) {
                return self.draw_thread(pixels, inbox, contact.id.clone(), contact.name.clone());
            }
            self.reset();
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
        name: String,
    ) -> Result<(), &'static str> {
        text(pixels, Rect(96, 60, 46, 28), "‹", 26.0, INK, true);
        text(pixels, Rect(88, 132, 290, 36), &name, 23.0, GOLD, true);
        card(pixels, Rect(73, 173, 320, 173), CARD);
        let messages = inbox.messages(&contact_id);
        let index = message_position(&messages, self.message.as_deref());
        if let Some(message) = messages.get(index) {
            if self.message.as_deref() != Some(&message.id) {
                self.scroll = 0.0;
            }
            self.max_scroll = draw_text(
                pixels,
                Rect(92, 188, 282, 144),
                &message.text,
                22.0,
                INK,
                TextFlow::Body {
                    offset: self.scroll,
                },
            );
            self.scroll = self.scroll.min(self.max_scroll);
            let count = messages.len();
            let id = message.id.clone();
            pager(pixels, index, count);
            inbox.mark_read(&id);
            self.message = Some(id);
        } else {
            text(
                pixels,
                Rect(90, 238, 286, 30),
                "メッセージはまだありません",
                18.0,
                MUTED,
                true,
            );
            self.message = None;
            self.scroll = 0.0;
            self.max_scroll = 0.0;
        }
        Ok(())
    }
}

fn message_position(messages: &[&Message], id: Option<&str>) -> usize {
    messages
        .iter()
        .position(|message| Some(message.id.as_str()) == id)
        .unwrap_or(0)
}

pub fn demo() -> Inbox {
    let mut inbox = Inbox::default();
    let contacts = [("demo-mama", "ママ"), ("demo-papa", "パパ")].map(|(id, name)| Contact {
        id: id.into(),
        name: name.into(),
    });
    let changes = [
        ("1", "demo-mama", "帰りにパンを買っていくね。"),
        (
            "2",
            "demo-mama",
            "おかえり！元気だった？\nおやつは台所にあるよ。",
        ),
        ("3", "demo-papa", "土曜日に公園へ行こうね。"),
    ]
    .into_iter()
    .enumerate()
    .map(|(i, (id, contact_id, text))| {
        Change::Created(Message {
            id: id.into(),
            contact_id: contact_id.into(),
            text: text.into(),
            occurred_at_ms: i as i64,
        })
    })
    .collect();
    inbox.apply(contacts.into(), changes, 3);
    inbox
}

pub fn envelope(pixels: &mut [u32]) {
    for (row, y) in (223..243).enumerate() {
        for (column, x) in (18..50).enumerate() {
            let outline = row == 0 || row == 19 || column == 0 || column == 31;
            let fold = row == column.min(31 - column) * 3 / 4;
            pixels[y * WIDTH + x] = if outline || fold { GOLD } else { 0x53391f };
        }
    }
}

#[derive(Clone, Copy)]
struct Rect(usize, usize, usize, usize);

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
    Body { offset: f64 },
}

#[cfg(target_os = "macos")]
fn draw_text(
    pixels: &mut [u32],
    Rect(x, y, w, h): Rect,
    value: &str,
    size: f64,
    color: u32,
    flow: TextFlow,
) -> f64 {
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
            offset: f64,
            font_size: f64,
            color: u32,
            centered: bool,
            wrap: bool,
        ) -> f64;
    }
    assert_eq!(pixels.len(), WIDTH * HEIGHT);
    let (centered, wrap, offset) = match flow {
        TextFlow::Label { centered } => (centered, false, 0.0),
        TextFlow::Body { offset } => (false, true, offset),
    };
    let overflow = unsafe {
        rauna_message_text(
            pixels.as_mut_ptr(),
            WIDTH,
            value.as_ptr(),
            value.len(),
            x as f64,
            y as f64,
            w as f64,
            h as f64,
            offset,
            size,
            color,
            centered,
            wrap,
        )
    };
    for row in y..y + h {
        for pixel in &mut pixels[row * WIDTH + x..row * WIDTH + x + w] {
            *pixel &= 0x00ff_ffff;
        }
    }
    overflow
}

#[cfg(not(target_os = "macos"))]
fn draw_text(
    pixels: &mut [u32],
    Rect(x, y, w, h): Rect,
    value: &str,
    _size: f64,
    color: u32,
    flow: TextFlow,
) -> f64 {
    const GLYPHS: &[u8] = include_bytes!("../../assets/ui/ssid-glyphs.bin");
    let columns = w / 12;
    let rows = h / 22;
    let lines: Vec<Vec<char>> = match flow {
        TextFlow::Label { .. } => vec![value.chars().take(columns).collect()],
        TextFlow::Body { .. } => value
            .split('\n')
            .flat_map(|line| {
                line.chars()
                    .collect::<Vec<_>>()
                    .chunks(columns)
                    .map(<[char]>::to_vec)
                    .collect::<Vec<_>>()
            })
            .collect(),
    };
    let max = lines.len().saturating_sub(rows) * 22;
    let offset = match flow {
        TextFlow::Label { .. } => 0,
        TextFlow::Body { offset } => (offset as usize).min(max) / 22,
    };
    for (row, line) in lines.iter().skip(offset).take(rows).enumerate() {
        let left = if matches!(flow, TextFlow::Label { centered: true }) {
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
                if alpha >= 16 {
                    pixels[(y + row * 22 + i / 12) * WIDTH + x + left + index * 12 + i % 12] =
                        color;
                }
            }
        }
    }
    max as f64
}
