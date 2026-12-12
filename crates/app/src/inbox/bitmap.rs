use super::{Inbox, Message};
use crate::{
    preview::decode_background,
    ui::{DISPLAY_SIZE, Point},
};

const FONT: &[u8] = include_bytes!("../../../../assets/ui/fonts/inbox-jp.bin");
const BACKDROP: &[u8] = include_bytes!("../../../../assets/ui/messages_inbox.rgb565.zlib");
const OFFLINE: &[u8] = include_bytes!("../../../../assets/ui/messages.rgb565.zlib");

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

pub const ENVELOPE_ROWS: std::ops::Range<usize> = 222..244;

pub fn envelope_pixel(x: usize, y: usize) -> Option<u16> {
    if !(18..50).contains(&x) || !(223..243).contains(&y) {
        return None;
    }
    let column = x - 18;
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
}

impl View {
    pub fn tap(&mut self, point: Point, inbox: &Inbox) -> bool {
        let Point { x, y } = point;
        if let Some(contact) = self.contact.as_deref() {
            if (91..145).contains(&x) && (57..100).contains(&y) {
                self.contact = None;
                self.message = None;
                return true;
            }
            if !(348..404).contains(&y) {
                return false;
            }
            let messages = inbox.messages(contact);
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
        let mut frame = decode_background(BACKDROP)?;
        if !online {
            centered(&mut frame, 103, "通信できません", MUTED);
        }
        if let Some(id) = self.contact.as_deref() {
            if let Some(contact) = inbox.contacts.iter().find(|contact| contact.id == id) {
                return Ok(self.draw_thread(
                    frame,
                    inbox,
                    contact.id.clone(),
                    contact.name.clone(),
                ));
            }
            *self = Self::default();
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
    ) -> Vec<u8> {
        draw_line(&mut frame, 105, 59, "‹".chars(), INK);
        let name: String = name.chars().take(14).collect();
        centered(&mut frame, 132, &name, GOLD);
        rectangle(&mut frame, 72, 173, 322, 171, CARD);
        let messages = inbox.messages(&contact_id);
        if let Some(index) = self.current_message(&messages) {
            let message = messages[index];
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
                draw_line(&mut frame, 93, 184 + row * LINE_HEIGHT, line.chars(), INK);
            }
            pager(
                &mut frame,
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
        frame
    }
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

fn pager(frame: &mut [u8], left: bool, right: bool, position: Option<(usize, usize)>) {
    for (show, x, arrow) in [(left, 106, "‹"), (right, 307, "›")] {
        if show {
            rectangle(frame, x, 352, 52, 44, CARD);
            draw_line(frame, x + 16, 364, arrow.chars(), INK);
        }
    }
    if let Some((index, count)) = position {
        centered(frame, 363, &format!("{index}/{count}"), MUTED);
    }
}

fn centered(frame: &mut [u8], y: usize, text: &str, color: u16) {
    let x = SIZE.saturating_sub(text.chars().count() * CELL) / 2;
    draw_line(frame, x, y, text.chars(), color);
}

fn draw_line(frame: &mut [u8], x: usize, y: usize, chars: impl Iterator<Item = char>, color: u16) {
    let count = usize::from(u16::from_le_bytes([FONT[0], FONT[1]]));
    let (codes, masks) = FONT[2..].split_at(count * 2);
    let codes = codes.as_chunks::<2>().0;
    for (column, character) in chars.enumerate() {
        let x = x + column * CELL;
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
        for row in 0..CELL {
            for col in 0..CELL {
                let bit = row * CELL + col;
                if mask[bit / 8] & (0x80 >> (bit % 8)) != 0 {
                    let at = ((y + row) * SIZE + x + col) * 2;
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
        assert!(view.tap(Point { x: 326, y: 373 }, &inbox));
        view.draw(&mut inbox, true).unwrap();
        assert!(!inbox.is_unread("1"));
        inbox.apply(inbox.contacts.clone(), vec![Change::Deleted("2".into())], 4);
        assert_ne!(view.draw(&mut inbox, false).unwrap(), thread);
    }

    #[test]
    fn wraps_japanese_and_preserves_empty_lines() {
        let text = "あいうえおかきくけこさしすせそ\n\nつぎ";
        assert_eq!(
            lines(text).collect::<Vec<_>>(),
            ["あいうえおかきくけこさしすせ", "そ", "", "つぎ"]
        );
    }
}
