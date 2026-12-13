use super::{
    Inbox, Message,
    compose::{
        BACK, CONVERT, Compose, DELETE, EDIT, Edit, KEYS, NEWLINE, REVIEW, Rect, SEND,
        candidate_rect, demo_candidates, key_rect, tail,
    },
};
use crate::{
    preview::decode_background,
    ui::{DISPLAY_SIZE, Point, Release},
};

const FONT: &[u8] = include_bytes!("../../../../assets/ui/fonts/inbox-jp.bin");
const BACKDROP: &[u8] = include_bytes!("../../../../assets/ui/messages_inbox.rgb565.zlib");
const OFFLINE: &[u8] = include_bytes!("../../../../assets/ui/messages.rgb565.zlib");
const THREAD: &[u8] = include_bytes!("../../../../assets/ui/messages_thread.rgb565.zlib");
const THREAD_OFFLINE: &[u8] =
    include_bytes!("../../../../assets/ui/messages_thread_offline.rgb565.zlib");

const SIZE: usize = DISPLAY_SIZE as usize;
const CELL: usize = 20;
const GLYPH_BYTES: usize = CELL * CELL / 8;
const LINE_HEIGHT: usize = 24;
const BODY_COLUMNS: usize = 14;
const BODY_ROWS: usize = 6;
const CONTACTS_PER_PAGE: usize = 3;

const INK: u16 = 0xf71a;
const MUTED: u16 = 0xb657;
const GOLD: u16 = 0xf652;
const CARD: u16 = 0x3288;
const SENT: u16 = 0xc5b1;
const SENT_INK: u16 = 0x1964;
const DEMO_SEND: Rect = Rect(112, 378, 242, 50);
const THREAD_PAGER_Y: usize = 328;
const LIST_PAGER_Y: usize = 352;

pub const ENVELOPE_ROWS: std::ops::Range<usize> = 222..244;
pub const ENVELOPE_COLUMNS: std::ops::Range<usize> = 15..47;

pub fn envelope_pixel(x: usize, y: usize) -> Option<u16> {
    if !ENVELOPE_COLUMNS.contains(&x) || !(223..243).contains(&y) {
        return None;
    }
    let column = x - ENVELOPE_COLUMNS.start;
    let row = y - 223;
    let outline = row == 0 || row == 19 || column == 0 || column == 31;
    let fold = row == column.min(31 - column) * 3 / 4;
    Some(if outline || fold { GOLD } else { 0x51c3 })
}

#[derive(Default)]
pub struct View {
    contact_page: usize,
    contact: Option<String>,
    message: Option<String>,
    body_page: usize,
    demo: bool,
    compose: Option<Compose>,
    sent: Vec<Message>,
}

impl View {
    pub fn new(demo: bool) -> Self {
        Self {
            demo,
            ..Self::default()
        }
    }

    pub fn reset(&mut self) {
        *self = Self {
            demo: self.demo,
            sent: std::mem::take(&mut self.sent),
            ..Self::default()
        };
    }

    pub fn sent_count(&self) -> usize {
        self.sent.len()
    }

    pub fn is_detail(&self) -> bool {
        self.contact.is_some()
    }

    pub fn update_flick(&mut self, contact: Option<(Point, Point)>) -> bool {
        self.compose
            .as_mut()
            .is_some_and(|compose| compose.update_flick(contact))
    }

    pub fn release(&mut self, release: Release, inbox: &Inbox, online: bool) -> bool {
        if let Some(compose) = &mut self.compose {
            if !online {
                self.compose = None;
                return true;
            }
            return match compose.input(release) {
                Edit::Unchanged => false,
                Edit::Changed => true,
                Edit::Convert(request) => {
                    compose.resolve(request.id, demo_candidates(&request.reading))
                }
                Edit::Back => {
                    self.compose = None;
                    true
                }
                Edit::Sent(text) => {
                    let id = format!("demo-sent-{}", self.sent.len());
                    self.sent.push(Message {
                        id: id.clone(),
                        contact_id: self.contact.as_ref().unwrap().clone(),
                        text,
                        occurred_at_ms: 0,
                    });
                    self.message = Some(id);
                    self.body_page = 0;
                    self.compose = None;
                    true
                }
            };
        }
        if self.demo && online && self.contact.is_some() && DEMO_SEND.button_tap(release) {
            self.compose = Some(Compose::default());
            return true;
        }
        release.tap && self.tap(release.end, inbox)
    }

    fn history<'a>(&'a self, contact: &str, inbox: &'a Inbox) -> Vec<&'a Message> {
        self.sent
            .iter()
            .rev()
            .filter(|m| m.contact_id == contact)
            .chain(inbox.messages(contact))
            .collect()
    }

    pub fn tap(&mut self, point: Point, inbox: &Inbox) -> bool {
        let Point { x, y } = point;
        if let Some(contact) = self.contact.as_deref() {
            if BACK.contains(point) {
                self.contact = None;
                self.message = None;
                return true;
            }
            let top = THREAD_PAGER_Y as i32;
            if !(top - 4..top + 45).contains(&y) {
                return false;
            }
            let messages = self.history(contact, inbox);
            let Some(index) = self.current_message(&messages) else {
                return false;
            };
            let inbound = messages[index];
            let total_body_pages = body_pages(&inbound.text);
            let (next_index, next_body) = if (98..166).contains(&x) {
                if self.body_page > 0 {
                    (index, self.body_page - 1)
                } else if index > 0 {
                    (index - 1, body_pages(&messages[index - 1].text) - 1)
                } else {
                    return false;
                }
            } else if (300..368).contains(&x) {
                if self.body_page + 1 < total_body_pages {
                    (index, self.body_page + 1)
                } else if index + 1 < messages.len() {
                    (index + 1, 0)
                } else {
                    return false;
                }
            } else {
                return false;
            };
            self.message = Some(messages[next_index].id.clone());
            self.body_page = next_body;
            return true;
        }

        if (348..404).contains(&y) {
            if (98..166).contains(&x) && self.contact_page > 0 {
                self.contact_page -= 1;
                return true;
            }
            if (300..368).contains(&x)
                && self.contact_page + 1 < inbox.contacts.len().div_ceil(CONTACTS_PER_PAGE)
            {
                self.contact_page += 1;
                return true;
            }
        }
        if (82..384).contains(&x) && (132..324).contains(&y) {
            let row = (y as usize - 132) / 64;
            if (y as usize - 132) % 64 < 54
                && let Some(contact) = inbox
                    .contacts
                    .get(self.contact_page * CONTACTS_PER_PAGE + row)
            {
                self.contact = Some(contact.id.clone());
                self.message = None;
                self.body_page = 0;
                return true;
            }
        }
        false
    }

    pub fn draw(&mut self, inbox: &mut Inbox, online: bool) -> Result<Vec<u8>, &'static str> {
        if !online && inbox.contacts.is_empty() {
            return decode_background(OFFLINE);
        }
        if let Some(id) = self.contact.as_deref() {
            if let Some(contact) = inbox.contacts.iter().find(|contact| contact.id == id) {
                if let Some(compose) = &self.compose {
                    let mut frame = decode_background(THREAD)?;
                    draw_compose(&mut frame, compose, &contact.name);
                    return Ok(frame);
                }
                let frame = decode_background(if online { THREAD } else { THREAD_OFFLINE })?;
                return Ok(self.draw_thread(
                    frame,
                    inbox,
                    contact.id.clone(),
                    contact.name.clone(),
                    online,
                ));
            }
            self.reset();
        }
        let mut frame = decode_background(BACKDROP)?;
        if !online {
            centered(&mut frame, 103, "通信できません", MUTED);
        }
        if inbox.contacts.is_empty() {
            centered(&mut frame, 213, "連絡先はまだありません", MUTED);
        }
        let pages = inbox.contacts.len().div_ceil(CONTACTS_PER_PAGE);
        self.contact_page = self.contact_page.min(pages.saturating_sub(1));
        for (row, contact) in inbox
            .contacts
            .iter()
            .skip(self.contact_page * CONTACTS_PER_PAGE)
            .take(CONTACTS_PER_PAGE)
            .enumerate()
        {
            let y = 132 + row * 64;
            rectangle(&mut frame, 82, y, 302, 54, CARD);
            draw_line(&mut frame, 100, y + 17, contact.name.chars().take(11), INK);
            if inbox
                .messages(&contact.id)
                .iter()
                .any(|message| inbox.is_unread(&message.id))
            {
                rectangle(&mut frame, 350, y + 23, 8, 8, GOLD);
            }
        }
        pager(
            &mut frame,
            LIST_PAGER_Y,
            self.contact_page > 0,
            self.contact_page + 1 < pages,
            None,
        );
        Ok(frame)
    }

    fn current_message(&self, messages: &[&Message]) -> Option<usize> {
        if messages.is_empty() {
            return None;
        }
        Some(
            messages
                .iter()
                .position(|message| self.message.as_deref() == Some(message.id.as_str()))
                .unwrap_or(0),
        )
    }

    fn draw_thread(
        &mut self,
        mut frame: Vec<u8>,
        inbox: &mut Inbox,
        contact_id: String,
        name: String,
        online: bool,
    ) -> Vec<u8> {
        let name: String = name.chars().take(11).collect();
        centered(&mut frame, 54, &name, INK);
        let messages: Vec<_> = self
            .sent
            .iter()
            .rev()
            .filter(|m| m.contact_id == contact_id)
            .chain(inbox.messages(&contact_id))
            .collect();
        if let Some(index) = self.current_message(&messages) {
            let message = messages[index];
            let sent = message.id.starts_with("demo-sent-") && self.demo;
            let (x, fill, ink) = if sent {
                (108, SENT, SENT_INK)
            } else {
                (72, CARD, INK)
            };
            rectangle(&mut frame, x, 173, 322, THREAD_PAGER_Y - 175, fill);
            if self.message.as_deref() != Some(&message.id) {
                self.body_page = 0;
            }
            let pages = body_pages(&message.text);
            self.body_page = self.body_page.min(pages - 1);
            for (row, line) in lines(&message.text)
                .skip(self.body_page * BODY_ROWS)
                .take(BODY_ROWS)
                .enumerate()
            {
                draw_line(
                    &mut frame,
                    x + 17,
                    184 + row * LINE_HEIGHT,
                    line.chars(),
                    ink,
                );
            }
            pager(
                &mut frame,
                THREAD_PAGER_Y,
                index > 0 || self.body_page > 0,
                index + 1 < messages.len() || self.body_page + 1 < pages,
                Some((index + 1, messages.len())),
            );
            let id = message.id.clone();
            self.message = Some(id.clone());
            inbox.mark_read(&id);
        } else {
            centered(&mut frame, 239, "メッセージはありません", MUTED);
            self.message = None;
        }
        if online && self.demo {
            compose_button(&mut frame, DEMO_SEND, "メッセージを送る", true);
        }
        frame
    }
}

fn draw_compose(frame: &mut [u8], compose: &Compose, name: &str) {
    centered(frame, 54, &name.chars().take(11).collect::<String>(), INK);
    if compose.is_review() {
        centered(frame, 109, "デモ送信の確認", MUTED);
        rectangle(frame, 75, 135, 316, 197, CARD);
        for (row, line) in lines(compose.body()).enumerate() {
            draw_line(frame, 92, 143 + row * 22, line.chars(), INK);
        }
        compose_button(frame, EDIT, "修正する", false);
        compose_button(frame, SEND, "送信する", true);
        return;
    }
    if !compose.candidates().is_empty() {
        centered(frame, 106, "変換候補", MUTED);
        for (index, value) in compose.candidates().iter().enumerate() {
            let label = if value == compose.reading() {
                "そのまま確定".into()
            } else {
                value.chars().take(13).collect::<String>()
            };
            compose_button(frame, candidate_rect(index), &label, index == 0);
        }
        return;
    }
    rectangle(frame, 76, 106, 314, 54, CARD);
    if compose.body().is_empty() && compose.reading().is_empty() {
        centered(frame, 126, "メッセージを入力", MUTED);
    } else {
        draw_line(frame, 91, 109, tail(compose.body(), 14).chars(), INK);
        draw_line(frame, 91, 134, tail(compose.reading(), 14).chars(), GOLD);
    }
    for (index, key) in KEYS.iter().enumerate() {
        let label = if index == 9 {
            "小゛゜".into()
        } else {
            key[0].to_string()
        };
        compose_button(frame, key_rect(index), &label, false);
    }
    compose_button(frame, DELETE, "削除", false);
    compose_button(frame, NEWLINE, "改行", false);
    compose_button(frame, CONVERT, "変換", compose.can_convert());
    compose_button(frame, REVIEW, "内容を確認", compose.can_review());
    for (Rect(x, y, w, h), label, selected) in compose.flick_tiles() {
        let (fill, ink) = if selected {
            (SENT, SENT_INK)
        } else {
            (0x4bed, INK)
        };
        rectangle(frame, x, y, w, h, SENT_INK);
        rectangle(frame, x + 1, y + 1, w - 2, h - 2, fill);
        draw_line(
            frame,
            x + (w - CELL) / 2,
            y + (h - CELL) / 2,
            [label].into_iter(),
            ink,
        );
    }
}

fn compose_button(frame: &mut [u8], Rect(x, y, w, h): Rect, label: &str, active: bool) {
    let (fill, color) = if active {
        (SENT, SENT_INK)
    } else {
        (CARD, INK)
    };
    for row in 0..h {
        let inset = [6, 4, 2, 1].get(row.min(h - 1 - row)).copied().unwrap_or(0);
        rectangle(frame, x + inset, y + row, w - inset * 2, 1, fill);
    }
    let step = if w < 50 { 2 } else { 1 };
    let cell = CELL / step;
    draw_glyphs(
        frame,
        x + (w - label.chars().count() * cell) / 2,
        y + (h - cell) / 2,
        label.chars(),
        color,
        step,
    );
}

fn lines(text: &str) -> impl Iterator<Item = &str> {
    text.split('\n').flat_map(|line| {
        let mut rest = Some(line);
        std::iter::from_fn(move || {
            let line = rest.take()?;
            if let Some((byte, _)) = line.char_indices().nth(BODY_COLUMNS) {
                rest = Some(&line[byte..]);
                Some(&line[..byte])
            } else {
                Some(line)
            }
        })
    })
}

fn body_pages(text: &str) -> usize {
    lines(text).count().div_ceil(BODY_ROWS).max(1)
}

fn pager(frame: &mut [u8], y: usize, left: bool, right: bool, position: Option<(usize, usize)>) {
    for (show, x, arrow) in [(left, 106, "‹"), (right, 307, "›")] {
        if show {
            rectangle(frame, x, y, 52, 44, CARD);
            draw_line(frame, x + 16, y + 12, arrow.chars(), INK);
        }
    }
    if let Some((index, count)) = position {
        centered(frame, y + 8, &format!("{index}/{count}"), MUTED);
    }
}

fn centered(frame: &mut [u8], y: usize, text: &str, color: u16) {
    let x = SIZE.saturating_sub(text.chars().count() * CELL) / 2;
    draw_line(frame, x, y, text.chars(), color);
}

fn draw_line(frame: &mut [u8], x: usize, y: usize, chars: impl Iterator<Item = char>, color: u16) {
    draw_glyphs(frame, x, y, chars, color, 1);
}

fn draw_glyphs(
    frame: &mut [u8],
    x: usize,
    y: usize,
    chars: impl Iterator<Item = char>,
    color: u16,
    step: usize,
) {
    let count = usize::from(u16::from_le_bytes([FONT[0], FONT[1]]));
    let (codes, masks) = FONT[2..].split_at(count * 2);
    let codes = codes.as_chunks::<2>().0;
    for (column, character) in chars.enumerate() {
        let x = x + column * (CELL / step);
        if x + CELL > SIZE {
            break;
        }
        let lookup = |c: char| {
            codes.binary_search_by_key(&(c as u32), |&pair| u32::from(u16::from_le_bytes(pair)))
        };
        let index = lookup(character)
            .or_else(|_| lookup('□'))
            .expect("Missing fallback glyph");
        let mask = &masks[index * GLYPH_BYTES..(index + 1) * GLYPH_BYTES];
        for row in (0..CELL).step_by(step) {
            for col in (0..CELL).step_by(step) {
                let bit = row * CELL + col;
                if mask[bit / 8] & (0x80 >> (bit % 8)) != 0 {
                    let at = ((y + row / step) * SIZE + x + col / step) * 2;
                    frame[at..at + 2].copy_from_slice(&color.to_le_bytes());
                }
            }
        }
    }
}

fn rectangle(frame: &mut [u8], x: usize, y: usize, width: usize, height: usize, color: u16) {
    for row in y..y + height {
        let start = (row * SIZE + x) * 2;
        for pixel in frame[start..start + width * 2].as_chunks_mut::<2>().0 {
            *pixel = color.to_le_bytes();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::inbox::{Change, demo_inbox};
    use crate::ui::{Navigation, PointerEvent};

    #[test]
    fn renders_contacts_and_marks_only_the_displayed_message_read() {
        let mut inbox = demo_inbox();
        let mut view = View::default();
        let contacts = view.draw(&mut inbox, true).unwrap();
        assert!(view.tap(Point { x: 200, y: 150 }, &inbox));
        let thread = view.draw(&mut inbox, true).unwrap();
        assert_ne!(contacts, thread);
        assert!(!inbox.is_unread("2"));
        assert!(inbox.is_unread("1"));
        assert!(view.tap(Point { x: 326, y: 348 }, &inbox));
        view.draw(&mut inbox, true).unwrap();
        assert!(!inbox.is_unread("1"));
        inbox.apply(inbox.contacts.clone(), vec![Change::Deleted("2".into())], 4);
        assert_ne!(view.draw(&mut inbox, false).unwrap(), thread);
        assert!(view.tap(Point { x: 26, y: 233 }, &inbox));
        assert!(!view.is_detail());
    }

    #[test]
    fn wraps_japanese_and_preserves_empty_lines() {
        let text = "あいうえおかきくけこさしすせそ\n\nつぎ";
        assert_eq!(
            lines(text).collect::<Vec<_>>(),
            ["あいうえおかきくけこさしすせ", "そ", "", "つぎ"]
        );
    }

    #[test]
    fn touch_flick_reaches_confirmation_and_draws_the_demo_reply() {
        let mut inbox = demo_inbox();
        let mut view = View::new(true);
        let mut nav = Navigation::default();
        let mut gesture = |from: Point, to: Point| {
            nav.handle(PointerEvent::Down(from));
            nav.handle(PointerEvent::Up(to));
            nav.take_message_release()
        };
        assert!(gesture(Point { x: 25, y: 233 }, Point { x: 160, y: 233 }).is_none());
        let mut press = |x, y| {
            let point = Point { x, y };
            gesture(point, point).unwrap()
        };
        assert!(view.release(press(210, 150), &inbox, true));
        assert!(view.release(press(230, 418), &inbox, true));
        assert!(!view.release(press(300, 385), &inbox, true));
        assert!(view.release(press(130, 200), &inbox, true));
        assert!(view.release(press(150, 385), &inbox, true));
        assert!(view.release(press(230, 170), &inbox, true));
        assert!(view.release(press(300, 385), &inbox, true));
        assert_eq!(view.sent_count(), 0);
        assert!(view.release(press(303, 389), &inbox, true));
        assert_eq!(view.sent_count(), 1);
        let frame = view.draw(&mut inbox, true).unwrap();
        let position = (210 * SIZE + 405) * 2;
        assert_eq!(&frame[position..position + 2], &SENT.to_le_bytes());
    }

    #[test]
    fn lower_buttons_accept_drift_without_sending_across_controls() {
        let inbox = demo_inbox();
        let mut view = View::new(true);
        let mut nav = Navigation::default();
        let gesture = |nav: &mut Navigation, start: Point, end: Point| {
            nav.handle(PointerEvent::Down(start));
            nav.handle(PointerEvent::Move(end));
            nav.handle(PointerEvent::Up(end));
            nav.take_message_release()
        };
        gesture(&mut nav, Point { x: 25, y: 233 }, Point { x: 160, y: 233 });
        let mut touch = |start, end| gesture(&mut nav, start, end).unwrap();
        assert!(view.tap(Point { x: 200, y: 150 }, &inbox));
        let open = touch(Point { x: 108, y: 398 }, Point { x: 125, y: 407 });
        assert!(!open.tap && open.near_tap);
        assert!(view.release(open, &inbox, true));

        let flick = touch(Point { x: 134, y: 185 }, Point { x: 113, y: 185 });
        assert!(view.release(flick, &inbox, true));
        let convert = touch(Point { x: 150, y: 352 }, Point { x: 150, y: 372 });
        assert!(view.release(convert, &inbox, true));
        let candidate = touch(Point { x: 230, y: 170 }, Point { x: 230, y: 170 });
        assert!(view.release(candidate, &inbox, true));
        let review = touch(Point { x: 300, y: 352 }, Point { x: 300, y: 372 });
        assert!(view.release(review, &inbox, true));
        let across = touch(Point { x: 220, y: 369 }, Point { x: 242, y: 369 });
        assert!(!view.release(across, &inbox, true));
        assert_eq!(view.sent_count(), 0);
        let send = touch(Point { x: 290, y: 399 }, Point { x: 291, y: 378 });
        assert!(view.release(send, &inbox, true));
        assert_eq!(view.sent[0].text, "い");
    }

    #[test]
    fn held_key_draws_and_highlights_flick_candidates_until_release_or_cancel() {
        let mut inbox = demo_inbox();
        let mut view = View::new(true);
        let mut nav = Navigation::default();
        nav.handle(PointerEvent::Down(Point { x: 25, y: 233 }));
        nav.handle(PointerEvent::Up(Point { x: 160, y: 233 }));
        assert!(view.tap(Point { x: 200, y: 150 }, &inbox));
        nav.set_messages_context(true, view.is_detail());
        let open = Point { x: 230, y: 400 };
        nav.handle(PointerEvent::Down(open));
        nav.handle(PointerEvent::Up(open));
        assert!(view.release(nav.take_message_release().unwrap(), &inbox, true));
        let idle = view.draw(&mut inbox, true).unwrap();

        let start = Point { x: 233, y: 187 };
        let left = Point { x: 181, y: 187 };
        nav.handle(PointerEvent::Down(start));
        assert!(view.update_flick(nav.message_contact()));
        let held = view.draw(&mut inbox, true).unwrap();
        let sample = |x, y| (y * SIZE + x) * 2;
        let left_fill = sample(162, 171);
        assert_eq!(&held[left_fill..left_fill + 2], &0x4bed_u16.to_le_bytes());

        nav.handle(PointerEvent::Move(left));
        assert!(view.update_flick(nav.message_contact()));
        let moved = view.draw(&mut inbox, true).unwrap();
        assert_eq!(&moved[left_fill..left_fill + 2], &SENT.to_le_bytes());
        nav.handle(PointerEvent::Cancel);
        assert!(view.update_flick(nav.message_contact()));
        assert_eq!(view.draw(&mut inbox, true).unwrap(), idle);

        nav.handle(PointerEvent::Down(start));
        assert!(view.update_flick(nav.message_contact()));
        nav.handle(PointerEvent::Up(left));
        assert!(view.release(nav.take_message_release().unwrap(), &inbox, true));
        assert!(view.update_flick(nav.message_contact()));
        let compose = view.compose.as_ref().unwrap();
        assert_eq!(compose.reading(), "き");
        assert_eq!(compose.flick_tiles().count(), 0);
    }
}
