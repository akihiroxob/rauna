use super::{
    Inbox, Message,
    api::{SendRequest, SendResult},
    compose::{
        BACK, CONVERT, Compose, ConversionRequest, DELETE, EDIT, Edit, KEYS, REVIEW, Rect, SEND,
        candidate_rect, demo_candidates, key_rect, tail,
    },
    thread::{self, BOTTOM, LEFT, RIGHT, SEND_BUTTON, TIMESTAMP_FONT_PX, TOP},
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
// ビットマップの元のフォントは 17 px。字形の余白を含むセルも同じ比率で縮める。
const TIMESTAMP_CELL: usize = (CELL * TIMESTAMP_FONT_PX + 8) / 17;
const GLYPH_BYTES: usize = CELL * CELL / 8;
const LINE_HEIGHT: usize = 24;
const BODY_COLUMNS: usize = (RIGHT - LEFT - 32) / CELL;
const CONTACTS_PER_PAGE: usize = 3;

const INK: u16 = 0xf71a;
const MUTED: u16 = 0xb657;
const GOLD: u16 = 0xf652;
const CARD: u16 = 0x3288;
const SENT: u16 = 0xc5b1;
const SENT_INK: u16 = 0x1964;
// 見た目は SVG に合わせ、押しやすいよう下側の当たり判定を広く取る。
pub const SEND_HIT: Rect = Rect(112, 368, 242, 60);
const RECEIVED: u16 = 0x3aa8;
const RECEIVED_INK: u16 = 0xef9d;
const TIMESTAMP: u16 = 0xc697;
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
    scroll: Option<usize>,
    max_scroll: usize,
    demo: bool,
    compose: Option<Compose>,
    /// 入力画面の背景。キーを押すたびに展開し直すと、表示が遅れる。
    compose_background: Vec<u8>,
    /// まだ Worker に尋ねていない変換。
    conversion: Option<ConversionRequest>,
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

    pub fn take_send(
        &mut self,
        make_key: impl FnOnce() -> Option<String>,
        online: bool,
    ) -> Option<SendRequest> {
        self.compose
            .as_mut()?
            .take_send(self.contact.as_deref()?, make_key, online)
    }

    /// 変換を尋ねる。通信できなければ、かなのまま確定できるようにする。
    pub fn take_conversion(&mut self, online: bool) -> Option<ConversionRequest> {
        let request = self.conversion.take()?;
        let compose = self.compose.as_ref()?;
        if online && compose.is_converting(request.id) {
            return Some(request);
        }
        self.finish_conversion(request.id, Vec::new());
        None
    }

    pub fn finish_conversion(&mut self, id: u32, candidates: Vec<String>) -> bool {
        self.compose
            .as_mut()
            .is_some_and(|compose| compose.resolve(id, candidates))
    }

    pub fn finish_send(&mut self, result: SendResult) -> bool {
        if !self
            .compose
            .as_mut()
            .is_some_and(|compose| compose.finish_send(&result))
        {
            return false;
        }
        if result.accepted {
            self.compose = None;
            self.scroll = None;
        }
        true
    }

    pub fn is_composing(&self) -> bool {
        self.compose.is_some()
    }

    pub fn is_typing(&self) -> bool {
        self.compose.as_ref().is_some_and(Compose::is_typing)
    }

    pub fn is_detail(&self) -> bool {
        self.contact.is_some()
    }

    pub fn update_flick(&mut self, contact: Option<(Point, Point)>) -> bool {
        self.compose
            .as_mut()
            .is_some_and(|compose| compose.update_flick(contact))
    }

    pub fn release(
        &mut self,
        release: Release,
        inbox: &Inbox,
        online: bool,
        time: Option<std::time::SystemTime>,
    ) -> bool {
        if let Some(compose) = &mut self.compose {
            return match compose.input(release) {
                Edit::Unchanged => false,
                Edit::Changed => true,
                Edit::Convert(request) if !self.demo => {
                    self.conversion = Some(request);
                    true
                }
                Edit::Convert(request) => {
                    compose.resolve(request.id, demo_candidates(&request.reading))
                }
                Edit::Back => {
                    self.compose = None;
                    true
                }
                Edit::Sent(_) if !self.demo || !online => {
                    compose.queue_send(online);
                    true
                }
                Edit::Sent(text) => {
                    let id = format!("demo-sent-{}", self.sent.len());
                    self.sent.push(Message {
                        id,
                        contact_id: self.contact.as_ref().unwrap().clone(),
                        text,
                        occurred_at_ms: time
                            .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
                            .map_or(0, |elapsed| elapsed.as_millis() as i64),
                        sent: true,
                    });
                    self.scroll = None;
                    self.compose = None;
                    true
                }
            };
        }
        if online && self.contact.is_some() && SEND_HIT.button_tap(release) {
            self.compose = Some(Compose::default());
            return true;
        }
        if self.contact.is_some()
            && let Some(delta) = thread::swipe_delta(release)
        {
            let current = self.scroll.unwrap_or(self.max_scroll);
            let next = current.saturating_add_signed(delta).min(self.max_scroll);
            self.scroll = (next < self.max_scroll).then_some(next);
            return next != current;
        }
        let backs = release.near_tap && BACK.contains(release.start) && BACK.contains(release.end);
        (release.tap || backs) && self.tap(release.end, inbox)
    }

    pub fn tap(&mut self, point: Point, inbox: &Inbox) -> bool {
        let Point { x, y } = point;
        if self.contact.is_some() {
            if BACK.contains(point) {
                self.contact = None;
                return true;
            }
            return false;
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
                    .contacts_by_recent()
                    .get(self.contact_page * CONTACTS_PER_PAGE + row)
            {
                self.contact = Some(contact.id.clone());
                self.scroll = None;
                self.max_scroll = 0;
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
                    if self.compose_background.is_empty() {
                        self.compose_background = decode_background(THREAD)?;
                    }
                    let mut frame = self.compose_background.clone();
                    draw_compose(&mut frame, compose, &contact.name, self.demo, online);
                    return Ok(frame);
                }
                self.compose_background = Vec::new();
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
            .contacts_by_recent()
            .into_iter()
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
        );
        Ok(frame)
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

        let bubbles = thread::bubbles(inbox, &self.sent, &contact_id, self.demo);
        let mut y = TOP;
        let layout: Vec<_> = bubbles
            .iter()
            .map(|bubble| {
                let (columns, rows) = lines(bubble.body, BODY_COLUMNS)
                    .fold((0, 0), |(columns, rows), line| {
                        (columns.max(line.chars().count()), rows + 1)
                    });
                let width = bubble
                    .demo_width
                    .unwrap_or((columns * CELL + 32).clamp(165, RIGHT - LEFT));
                let height = 48 + (rows - 1) * LINE_HEIGHT;
                let x = if bubble.sent { RIGHT - width } else { LEFT };
                let rect = Rect(x, y, width, height);
                y += height + 32;
                rect
            })
            .collect();
        self.max_scroll = y.saturating_sub(BOTTOM + 12);
        let offset = self.scroll.unwrap_or(self.max_scroll).min(self.max_scroll);
        self.scroll = (offset < self.max_scroll).then_some(offset);
        let clip = TOP + offset..BOTTOM + offset;

        if bubbles.is_empty() {
            centered(&mut frame, 228, "メッセージはありません", MUTED);
        }
        let mut read = Vec::new();
        for (bubble, rect @ Rect(x, y, width, height)) in bubbles.into_iter().zip(layout) {
            if y + height + 4 + TIMESTAMP_CELL <= clip.start || y >= clip.end {
                continue;
            }
            let (fill, ink) = if bubble.sent {
                (SENT, SENT_INK)
            } else {
                (RECEIVED, RECEIVED_INK)
            };
            rounded(&mut frame, rect, 13, fill, offset, clip.clone());

            // 表示領域と交わる行だけを描く。長い本文は上に戻って読める。
            let text_y = y + 13;
            let first_line = clip
                .start
                .saturating_sub(text_y + CELL - 1)
                .div_ceil(LINE_HEIGHT);
            for (index, line) in lines(bubble.body, BODY_COLUMNS)
                .enumerate()
                .skip(first_line)
            {
                let line_y = text_y + index * LINE_HEIGHT;
                if line_y >= clip.end {
                    break;
                }
                draw_glyphs_clipped(
                    &mut frame,
                    Point {
                        x: (x + 16) as i32,
                        y: line_y as i32 - offset as i32,
                    },
                    line.chars(),
                    ink,
                    CELL,
                    TOP..BOTTOM,
                );
            }
            if let Some(ms) = bubble.time {
                let label = thread::timestamp(ms);
                let time_x = if bubble.sent {
                    x + width - label.len() * TIMESTAMP_CELL
                } else {
                    x + 2
                };
                draw_glyphs_clipped(
                    &mut frame,
                    Point {
                        x: time_x as i32,
                        y: (y + height + 4) as i32 - offset as i32,
                    },
                    label.chars(),
                    TIMESTAMP,
                    TIMESTAMP_CELL,
                    TOP..BOTTOM,
                );
            }
            if !bubble.sent
                && let Some(id) = bubble.id
                && text_y.max(clip.start) + 12 <= (y + height - 6).min(clip.end)
            {
                read.push(id.to_owned());
            }
        }
        for id in read {
            inbox.mark_read(&id);
        }
        if online {
            rounded(&mut frame, SEND_BUTTON, 22, SENT, 0, 0..SIZE);
            centered(&mut frame, 381, "メッセージを送る", SENT_INK);
        }
        frame
    }
}

fn draw_compose(frame: &mut [u8], compose: &Compose, name: &str, demo: bool, online: bool) {
    centered(frame, 54, &name.chars().take(11).collect::<String>(), INK);
    if compose.is_review() {
        centered(frame, 109, compose.review_title(demo, online), MUTED);
        rectangle(frame, 75, 135, 316, 197, CARD);
        for (row, line) in lines(compose.body(), 14).enumerate() {
            draw_line(frame, 92, 143 + row * 22, line.chars(), INK);
        }
        if !compose.is_sending() {
            compose_button(frame, EDIT, "修正する", false);
            compose_button(frame, SEND, "送信する", online);
        }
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
    compose_button(
        frame,
        CONVERT,
        compose.convert_label(),
        compose.can_convert(),
    );
    let (label, active) = compose.next_button();
    compose_button(frame, REVIEW, label, active);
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
        cell,
    );
}

fn lines(text: &str, columns: usize) -> impl Iterator<Item = &str> {
    text.split('\n').flat_map(move |line| {
        let mut rest = Some(line);
        std::iter::from_fn(move || {
            let line = rest.take()?;
            if let Some((byte, _)) = line.char_indices().nth(columns) {
                rest = Some(&line[byte..]);
                Some(&line[..byte])
            } else {
                Some(line)
            }
        })
    })
}

fn pager(frame: &mut [u8], y: usize, left: bool, right: bool) {
    for (show, x, arrow) in [(left, 106, "‹"), (right, 307, "›")] {
        if show {
            rectangle(frame, x, y, 52, 44, CARD);
            draw_line(frame, x + 16, y + 12, arrow.chars(), INK);
        }
    }
}

pub(crate) fn centered(frame: &mut [u8], y: usize, text: &str, color: u16) {
    let x = SIZE.saturating_sub(text.chars().count() * CELL) / 2;
    draw_line(frame, x, y, text.chars(), color);
}

fn draw_line(frame: &mut [u8], x: usize, y: usize, chars: impl Iterator<Item = char>, color: u16) {
    draw_glyphs(frame, x, y, chars, color, CELL);
}

fn draw_glyphs(
    frame: &mut [u8],
    x: usize,
    y: usize,
    chars: impl Iterator<Item = char>,
    color: u16,
    cell: usize,
) {
    draw_glyphs_clipped(
        frame,
        Point {
            x: x as i32,
            y: y as i32,
        },
        chars,
        color,
        cell,
        0..SIZE,
    );
}

fn draw_glyphs_clipped(
    frame: &mut [u8],
    Point { x, y }: Point,
    chars: impl Iterator<Item = char>,
    color: u16,
    cell: usize,
    clip: std::ops::Range<usize>,
) {
    let x = x as usize;
    let count = usize::from(u16::from_le_bytes([FONT[0], FONT[1]]));
    let (codes, masks) = FONT[2..].split_at(count * 2);
    let codes = codes.as_chunks::<2>().0;
    for (column, character) in chars.enumerate() {
        let x = x + column * cell;
        if x + cell > SIZE {
            break;
        }
        let lookup = |c: char| {
            codes.binary_search_by_key(&(c as u32), |&pair| u32::from(u16::from_le_bytes(pair)))
        };
        let index = lookup(character)
            .or_else(|_| lookup('□'))
            .expect("Missing fallback glyph");
        let mask = &masks[index * GLYPH_BYTES..(index + 1) * GLYPH_BYTES];
        for row in 0..cell {
            let row_y = (y + row as i32) as usize;
            if !clip.contains(&row_y) {
                continue;
            }
            let source_row = row * CELL / cell;
            for col in 0..cell {
                let source_col = col * CELL / cell;
                let bit = source_row * CELL + source_col;
                if mask[bit / 8] & (0x80 >> (bit % 8)) != 0 {
                    let at = (row_y * SIZE + x + col) * 2;
                    frame[at..at + 2].copy_from_slice(&color.to_le_bytes());
                }
            }
        }
    }
}

pub(crate) fn rounded(
    frame: &mut [u8],
    Rect(x, y, width, height): Rect,
    radius: usize,
    color: u16,
    offset: usize,
    clip: std::ops::Range<usize>,
) {
    for source_y in y.max(clip.start)..(y + height).min(clip.end) {
        let row = source_y - y;
        let depth = radius.saturating_sub(row.min(height - 1 - row) + 1);
        let inset = radius - (radius * radius - depth * depth).isqrt();
        rectangle(
            frame,
            x + inset,
            source_y - offset,
            width - inset * 2,
            1,
            color,
        );
    }
}

pub(crate) fn rectangle(
    frame: &mut [u8],
    x: usize,
    y: usize,
    width: usize,
    height: usize,
    color: u16,
) {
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
    use crate::inbox::{Change, demo_inbox, thread::jst_demo_time};
    use crate::ui::{Navigation, PointerEvent};

    #[test]
    fn the_device_asks_the_worker_once_and_can_keep_the_kana_when_offline() {
        let tap = |Rect(x, y, width, height): Rect| {
            let point = Point {
                x: (x + width / 2) as i32,
                y: (y + height / 2) as i32,
            };
            Release {
                start: point,
                end: point,
                tap: true,
                near_tap: true,
            }
        };
        let inbox = Inbox::default();
        let mut view = View {
            contact: Some("papa".into()),
            compose: Some(Compose::default()),
            ..View::new(false)
        };
        assert!(view.release(tap(key_rect(0)), &inbox, true, None));
        assert!(view.release(tap(CONVERT), &inbox, true, None));
        let request = view.take_conversion(true).unwrap();
        assert_eq!(request.reading, "あ");
        assert!(view.take_conversion(true).is_none());
        assert!(view.is_typing());
        assert!(view.finish_conversion(request.id, vec!["亜".into()]));
        assert!(!view.is_typing());

        view.compose = Some(Compose::default());
        assert!(view.release(tap(key_rect(1)), &inbox, true, None));
        assert!(view.release(tap(CONVERT), &inbox, true, None));
        assert!(view.take_conversion(false).is_none());
        assert_eq!(view.compose.unwrap().candidates(), ["か"]);
    }

    #[test]
    fn renders_demo_thread_with_both_bubble_colors_and_timestamps() {
        let mut inbox = demo_inbox();
        let mut view = View::new(true);
        let contacts = view.draw(&mut inbox, true).unwrap();
        assert!(view.tap(Point { x: 200, y: 150 }, &inbox));
        let thread = view.draw(&mut inbox, true).unwrap();
        assert_ne!(contacts, thread);
        assert!(!inbox.is_unread("2"));
        assert!(!inbox.is_unread("1"));
        assert!(inbox.is_unread("3"));
        for (x, y, color) in [(100, 130, RECEIVED), (368, 210, SENT), (100, 290, RECEIVED)] {
            let pixel = (y * SIZE + x) * 2;
            assert_eq!(&thread[pixel..pixel + 2], &color.to_le_bytes());
        }
        let time_rows = (167..187).filter(|&y| {
            let row = &thread[(y * SIZE + 87) * 2..(y * SIZE + 187) * 2];
            row.as_chunks::<2>().0.contains(&TIMESTAMP.to_le_bytes())
        });
        assert!(time_rows.count() >= 9);
        inbox.apply(inbox.contacts.clone(), vec![Change::Deleted("2".into())], 4);
        assert_ne!(view.draw(&mut inbox, false).unwrap(), thread);
        assert!(view.tap(Point { x: 26, y: 233 }, &inbox));
        assert!(!view.is_detail());
    }

    #[test]
    fn vertical_swipe_reveals_older_messages_and_keeps_header_fixed() {
        let mut inbox = demo_inbox();
        inbox.apply(
            inbox.contacts.clone(),
            vec![Change::Created(Message {
                id: "4".into(),
                contact_id: "demo-mama".into(),
                text: "折り返しを確認します。\n".repeat(12),
                occurred_at_ms: jst_demo_time(9, 0),
                sent: false,
            })],
            4,
        );
        let mut view = View::new(true);
        assert!(view.tap(Point { x: 200, y: 150 }, &inbox));
        let latest = view.draw(&mut inbox, true).unwrap();
        assert!(inbox.is_unread("1"));
        assert!(view.max_scroll > 200);

        let down = Release {
            start: Point { x: 230, y: 135 },
            end: Point { x: 230, y: 340 },
            tap: false,
            near_tap: false,
        };
        while view.release(down, &inbox, true, None) {}
        let older = view.draw(&mut inbox, true).unwrap();
        assert_eq!(view.scroll, Some(0));
        assert!(!inbox.is_unread("1"));
        assert_eq!(latest[..TOP * SIZE * 2], older[..TOP * SIZE * 2]);
        assert_ne!(latest, older);
    }

    #[test]
    fn wraps_japanese_and_preserves_empty_lines() {
        let text = "あいうえおかきくけこさしすせそ\n\nつぎ";
        assert_eq!(
            lines(text, 14).collect::<Vec<_>>(),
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
            nav.take_release()
        };
        assert!(gesture(Point { x: 25, y: 233 }, Point { x: 160, y: 233 }).is_none());
        let mut press = |x, y| {
            let point = Point { x, y };
            gesture(point, point).unwrap()
        };
        assert!(view.release(press(210, 150), &inbox, true, None));
        assert!(view.release(press(230, 418), &inbox, true, None));
        assert!(!view.release(press(300, 385), &inbox, true, None));
        assert!(view.release(press(130, 200), &inbox, true, None));
        assert!(view.release(press(150, 385), &inbox, true, None));
        assert!(view.release(press(230, 170), &inbox, true, None));
        assert!(view.release(press(300, 385), &inbox, true, None));
        assert_eq!(view.sent_count(), 0);
        assert!(view.release(press(303, 389), &inbox, true, None));
        assert_eq!(view.sent_count(), 1);
        let frame = view.draw(&mut inbox, true).unwrap();
        let position = (300 * SIZE + 368) * 2;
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
            nav.take_release()
        };
        gesture(&mut nav, Point { x: 25, y: 233 }, Point { x: 160, y: 233 });
        let mut touch = |start, end| gesture(&mut nav, start, end).unwrap();
        assert!(view.tap(Point { x: 200, y: 150 }, &inbox));
        let open = touch(Point { x: 108, y: 398 }, Point { x: 125, y: 407 });
        assert!(!open.tap && open.near_tap);
        assert!(view.release(open, &inbox, true, None));

        let flick = touch(Point { x: 134, y: 185 }, Point { x: 113, y: 185 });
        assert!(view.release(flick, &inbox, true, None));
        let convert = touch(Point { x: 150, y: 352 }, Point { x: 150, y: 372 });
        assert!(view.release(convert, &inbox, true, None));
        let candidate = touch(Point { x: 230, y: 170 }, Point { x: 230, y: 170 });
        assert!(view.release(candidate, &inbox, true, None));
        let review = touch(Point { x: 300, y: 352 }, Point { x: 300, y: 372 });
        assert!(view.release(review, &inbox, true, None));
        let across = touch(Point { x: 220, y: 369 }, Point { x: 242, y: 369 });
        assert!(!view.release(across, &inbox, true, None));
        assert_eq!(view.sent_count(), 0);
        let send = touch(Point { x: 290, y: 399 }, Point { x: 291, y: 378 });
        assert!(view.release(send, &inbox, true, None));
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
        assert!(view.release(nav.take_release().unwrap(), &inbox, true, None));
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
        assert!(view.release(nav.take_release().unwrap(), &inbox, true, None));
        assert!(view.update_flick(nav.message_contact()));
        let compose = view.compose.as_ref().unwrap();
        assert_eq!(compose.reading(), "き");
        assert_eq!(compose.flick_tiles().count(), 0);
    }
}
