use std::sync::atomic::{AtomicU32, Ordering};

use super::api::{SendRequest, SendResult};
use crate::ui::{Point, Release};

#[derive(Clone, Copy)]
pub struct Rect(pub usize, pub usize, pub usize, pub usize);

impl Rect {
    pub fn contains(self, Point { x, y }: Point) -> bool {
        let Rect(left, top, width, height) = self;
        (left..left + width).contains(&(x as usize)) && (top..top + height).contains(&(y as usize))
    }

    pub fn button_tap(self, release: Release) -> bool {
        let Rect(x, y, w, h) = self;
        let inside = |Point { x: px, y: py }: Point| {
            (x.saturating_sub(6)..x + w + 6).contains(&(px as usize))
                && (y.saturating_sub(6)..y + h + 6).contains(&(py as usize))
        };
        release.near_tap && inside(release.start) && inside(release.end)
    }
}

const LIMIT: usize = 60;
const MAX_CANDIDATES: usize = 4;
// 入力画面を閉じて開き直したあとも、前の画面の応答と識別できるようにする。
static NEXT_CONVERSION: AtomicU32 = AtomicU32::new(1);
pub const KEYS: [[char; 5]; 12] = [
    ['あ', 'い', 'う', 'え', 'お'],
    ['か', 'き', 'く', 'け', 'こ'],
    ['さ', 'し', 'す', 'せ', 'そ'],
    ['た', 'ち', 'つ', 'て', 'と'],
    ['な', 'に', 'ぬ', 'ね', 'の'],
    ['は', 'ひ', 'ふ', 'へ', 'ほ'],
    ['ま', 'み', 'む', 'め', 'も'],
    ['や', '\0', 'ゆ', '\0', 'よ'],
    ['ら', 'り', 'る', 'れ', 'ろ'],
    ['\0'; 5],
    ['わ', 'を', 'ん', 'ー', ' '],
    ['、', '。', '？', '！', '…'],
];
pub const CONVERT: Rect = Rect(96, 356, 128, 55);
pub const REVIEW: Rect = Rect(242, 356, 128, 55);
pub const SEND: Rect = Rect(242, 340, 128, 57);
pub const EDIT: Rect = Rect(96, 340, 128, 57);
pub const DELETE: Rect = Rect(390, 186, 54, 116);
/// 画面の端まで反応させ、キーとの間だけをあける。
const DELETE_HIT: Rect = Rect(392, 166, 68, 158);
/// 戻るの矢印。`ui::BACK_HIT` と同じ範囲。
pub const BACK: Rect = Rect(0, 173, 78, 120);

#[derive(Default)]
pub struct Compose {
    // 確定していない読みは送信する本文に含めない。
    body: String,
    reading: String,
    pending: Option<u32>,
    candidates: Vec<String>,
    review: bool,
    flick: Option<FlickPreview>,
    send: SendState,
    retry: Option<(String, String)>,
}

#[derive(Default, PartialEq, Eq)]
enum SendState {
    #[default]
    Draft,
    Queued,
    Sending,
    Failed,
}

#[derive(Clone, Copy, PartialEq, Eq)]
struct FlickPreview {
    key: usize,
    direction: usize,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ConversionRequest {
    pub id: u32,
    // 候補の取得に必要な読みだけを渡し、すでに確定した本文は送らない。
    pub reading: String,
}

pub enum Edit {
    Unchanged,
    Changed,
    Back,
    Convert(ConversionRequest),
    Sent(String),
}

impl Compose {
    pub fn update_flick(&mut self, contact: Option<(Point, Point)>) -> bool {
        let next = contact
            .filter(|_| !self.review && self.candidates.is_empty())
            .and_then(|(start, current)| {
                let key = key_at(start)?;
                // 指を動かして隣のキーに重なっても、最初に押したキーの候補を出す。
                (KEYS[key][0] != '\0').then_some(FlickPreview {
                    key,
                    direction: direction(start, current),
                })
            });
        std::mem::replace(&mut self.flick, next) != next
    }

    pub fn flick_tiles(&self) -> impl Iterator<Item = (Rect, char, bool)> + '_ {
        self.flick.into_iter().flat_map(|preview| {
            let Rect(x, y, w, h) = key_rect(preview.key);
            let left = x + w / 2 - 25;
            let top = y + h / 2 - 25;
            // 方向の並びは KEYS と direction() の中央・左・上・右・下にそろえる。
            let positions = [
                (left, top),
                (left - 52, top),
                (left, top - 52),
                (left + 52, top),
                (left, top + 52),
            ];
            KEYS[preview.key]
                .into_iter()
                .zip(positions)
                .enumerate()
                .filter(|(_, (character, _))| *character != '\0')
                .map(move |(index, (character, (x, y)))| {
                    let label = if character == ' ' { '空' } else { character };
                    (Rect(x, y, 50, 50), label, index == preview.direction)
                })
        })
    }

    pub fn input(&mut self, release: Release) -> Edit {
        if self.is_sending() {
            return Edit::Unchanged;
        }
        let Release {
            start, end, tap, ..
        } = release;
        if release.near_tap && BACK.contains(start) && BACK.contains(end) {
            if self.review || !self.candidates.is_empty() {
                self.review = false;
                self.candidates.clear();
                self.send = SendState::Draft;
                return Edit::Changed;
            }
            return Edit::Back;
        }
        if self.review {
            if EDIT.button_tap(release) {
                self.review = false;
                self.send = SendState::Draft;
                return Edit::Changed;
            }
            if SEND.button_tap(release) && self.can_review() {
                return Edit::Sent(self.body.clone());
            }
            return Edit::Unchanged;
        }
        if !self.candidates.is_empty() {
            // 候補を選んだタップを、背後にあるキーボードの操作としても扱わない。
            for (index, candidate) in self.candidates.iter().enumerate() {
                if candidate_rect(index).button_tap(release) {
                    self.body.push_str(candidate);
                    self.reading.clear();
                    self.candidates.clear();
                    return Edit::Changed;
                }
            }
            return Edit::Unchanged;
        }
        if CONVERT.button_tap(release) && self.can_convert() {
            let id = NEXT_CONVERSION.fetch_add(1, Ordering::Relaxed);
            self.pending = Some(id);
            return Edit::Convert(ConversionRequest {
                id,
                reading: self.reading.clone(),
            });
        }
        if REVIEW.button_tap(release) {
            if !self.reading.is_empty() {
                // 変換していない読みは、かなのまま本文に入れる。
                self.pending = None;
                self.body.push_str(&std::mem::take(&mut self.reading));
                return Edit::Changed;
            }
            if self.can_review() {
                self.review = true;
                return Edit::Changed;
            }
            return Edit::Unchanged;
        }
        if DELETE_HIT.button_tap(release) {
            let value = if self.reading.is_empty() {
                &mut self.body
            } else {
                &mut self.reading
            };
            return if value.pop().is_some() {
                self.pending = None;
                Edit::Changed
            } else {
                Edit::Unchanged
            };
        }
        let Some(index) = key_at(start) else {
            return Edit::Unchanged;
        };
        if index == 9 && tap {
            return if cycle(&mut self.reading) {
                self.pending = None;
                Edit::Changed
            } else {
                Edit::Unchanged
            };
        }
        let character = KEYS[index][direction(start, end)];
        if character != '\0' {
            self.push(character)
        } else {
            Edit::Unchanged
        }
    }

    fn push(&mut self, character: char) -> Edit {
        if self.body.chars().count() + self.reading.chars().count() >= LIMIT {
            return Edit::Unchanged;
        }
        self.pending = None;
        self.reading.push(character);
        Edit::Changed
    }

    pub fn resolve(&mut self, id: u32, values: Vec<String>) -> bool {
        // キー入力や削除のあとに届いた古い候補で、現在の読みを上書きしない。
        if self.pending != Some(id) {
            return false;
        }
        self.pending = None;
        let remaining = LIMIT - self.body.chars().count();
        // 最後の枠は、変換せずに読みを確定する選択肢に残す。
        for candidate in values {
            if self.candidates.len() >= MAX_CANDIDATES - 1 {
                break;
            }
            if !candidate.trim().is_empty()
                && candidate.chars().count() <= remaining
                && !candidate.contains('\n')
                && candidate != self.reading
                && !self.candidates.contains(&candidate)
            {
                self.candidates.push(candidate);
            }
        }
        // 候補がなくても、入力したかなを明示的に選んで確定できる。
        self.candidates.push(self.reading.clone());
        true
    }

    pub fn body(&self) -> &str {
        &self.body
    }
    pub fn reading(&self) -> &str {
        &self.reading
    }
    pub fn candidates(&self) -> &[String] {
        &self.candidates
    }
    pub fn is_review(&self) -> bool {
        self.review
    }
    /// キーボードを出しているか。
    pub fn is_typing(&self) -> bool {
        !self.review && self.candidates.is_empty()
    }
    pub fn is_sending(&self) -> bool {
        matches!(self.send, SendState::Queued | SendState::Sending)
    }

    pub fn review_title(&self, demo: bool, online: bool) -> &'static str {
        match self.send {
            SendState::Queued | SendState::Sending => "送信中",
            _ if !online => "通信できません",
            SendState::Failed => "送信を確認できません",
            _ if demo => "デモ送信の確認",
            _ => "送信内容の確認",
        }
    }

    pub fn queue_send(&mut self, online: bool) {
        self.send = if online {
            SendState::Queued
        } else {
            SendState::Failed
        };
    }

    pub fn take_send(
        &mut self,
        contact_id: &str,
        make_key: impl FnOnce() -> Option<String>,
        online: bool,
    ) -> Option<SendRequest> {
        if self.send != SendState::Queued {
            return None;
        }
        if !online {
            self.send = SendState::Failed;
            return None;
        }
        // 応答が途切れても、本文が同じなら以前のキーで照会・再送する。
        if !self
            .retry
            .as_ref()
            .is_some_and(|(body, _)| body == &self.body)
        {
            self.retry = make_key().map(|key| (self.body.clone(), key));
        }
        let Some((text, key)) = &self.retry else {
            self.send = SendState::Failed;
            return None;
        };
        self.send = SendState::Sending;
        Some(SendRequest {
            retry_key: key.clone(),
            conversation_id: contact_id.into(),
            text: text.clone(),
        })
    }

    pub fn finish_send(&mut self, result: &SendResult) -> bool {
        if self.send != SendState::Sending
            || !self
                .retry
                .as_ref()
                .is_some_and(|(_, key)| key == &result.key)
        {
            return false;
        }
        self.send = SendState::Failed;
        true
    }
    pub fn is_converting(&self, id: u32) -> bool {
        self.pending == Some(id)
    }
    pub fn convert_label(&self) -> &'static str {
        if self.pending.is_some() {
            "変換中"
        } else {
            "変換"
        }
    }
    pub fn can_convert(&self) -> bool {
        self.pending.is_none() && !self.reading.is_empty()
    }
    /// 打っている間は「決定」、確定したあとは「内容を確認」のボタンになる。
    pub fn next_button(&self) -> (&'static str, bool) {
        if self.reading.is_empty() {
            ("内容を確認", self.can_review())
        } else {
            ("決定", true)
        }
    }
    pub fn can_review(&self) -> bool {
        self.reading.is_empty() && !self.body.trim().is_empty()
    }
}

pub fn candidate_rect(index: usize) -> Rect {
    Rect(90, 138 + index * 62, 286, 54)
}

pub fn tail(text: &str, count: usize) -> &str {
    if count == 0 {
        return "";
    }
    let line = text.rsplit('\n').next().unwrap_or("");
    // UTF-8 の途中で切らないよう、末尾から文字の境界を探す。
    let start = line
        .char_indices()
        .rev()
        .nth(count.saturating_sub(1))
        .map_or(0, |(index, _)| index);
    &line[start..]
}

#[cfg(test)]
mod tests {
    use super::*;

    fn press(Rect(x, y, width, height): Rect) -> Release {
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
    }

    #[test]
    fn stale_conversion_does_not_replace_the_new_reading() {
        let mut draft = Compose {
            reading: "きょう".into(),
            ..Default::default()
        };
        let Edit::Convert(old) = draft.input(press(CONVERT)) else {
            panic!("conversion expected")
        };
        assert!(matches!(draft.input(press(key_rect(0))), Edit::Changed));
        let Edit::Convert(latest) = draft.input(press(CONVERT)) else {
            panic!("conversion expected")
        };
        assert!(draft.resolve(latest.id, vec![]));
        assert!(!draft.resolve(old.id, demo_candidates(&old.reading)));
        assert_eq!(draft.candidates(), ["きょうあ"]);
        assert!(draft.body().is_empty());
    }

    #[test]
    fn a_slightly_slipped_finger_still_deletes_one_character() {
        let mut draft = Compose {
            reading: "あい".into(),
            ..Default::default()
        };
        let Rect(x, y, width, _) = DELETE;
        let release = Release {
            start: Point {
                x: (x + width / 2) as i32,
                y: (y + 4) as i32,
            },
            end: Point {
                x: (x - 3) as i32,
                y: (y - 5) as i32,
            },
            tap: false,
            near_tap: true,
        };
        assert!(matches!(draft.input(release), Edit::Changed));
        assert_eq!(draft.reading(), "あ");
    }

    #[test]
    fn all_three_candidates_and_the_reading_itself_can_be_chosen() {
        let mut draft = Compose {
            reading: "はし".into(),
            ..Default::default()
        };
        let Edit::Convert(request) = draft.input(press(CONVERT)) else {
            panic!("conversion expected")
        };
        assert_eq!(draft.convert_label(), "変換中");
        let values = ["橋", "箸", "端", "梯"].map(String::from).to_vec();
        assert!(draft.resolve(request.id, values));
        assert_eq!(draft.candidates(), ["橋", "箸", "端", "はし"]);
        assert!(matches!(
            draft.input(press(candidate_rect(3))),
            Edit::Changed
        ));
        assert_eq!(draft.body(), "はし");
    }

    #[test]
    fn unconverted_kana_is_decided_first_and_then_reviewed() {
        let mut draft = Compose {
            body: "今日は".into(),
            reading: "たのしかった".into(),
            ..Default::default()
        };
        assert_eq!(draft.next_button(), ("決定", true));
        // 変換を待っている間でも決定でき、あとから届いた候補は使わない。
        let Edit::Convert(request) = draft.input(press(CONVERT)) else {
            panic!("conversion expected")
        };
        assert!(matches!(draft.input(press(REVIEW)), Edit::Changed));
        assert!(!draft.is_review());
        assert!(!draft.resolve(request.id, vec!["楽しかった".into()]));
        assert_eq!(draft.next_button(), ("内容を確認", true));
        assert!(matches!(draft.input(press(REVIEW)), Edit::Changed));
        assert!(draft.is_review());
        assert!(
            matches!(draft.input(press(SEND)), Edit::Sent(text) if text == "今日はたのしかった")
        );
        let mut empty = Compose::default();
        assert!(matches!(empty.input(press(REVIEW)), Edit::Unchanged));
    }

    #[test]
    fn selecting_a_candidate_commits_it_and_send_requires_review() {
        let mut draft = Compose {
            reading: "きょうはたのしかった".into(),
            ..Default::default()
        };
        let Edit::Convert(request) = draft.input(press(CONVERT)) else {
            panic!("conversion expected")
        };
        assert!(draft.resolve(request.id, demo_candidates(&request.reading)));
        assert!(matches!(
            draft.input(press(candidate_rect(0))),
            Edit::Changed
        ));
        assert_eq!(draft.body(), "今日は楽しかった");
        assert!(draft.reading().is_empty());
        assert!(matches!(draft.input(press(REVIEW)), Edit::Changed));
        assert!(matches!(draft.input(press(SEND)), Edit::Sent(body) if body == "今日は楽しかった"));
    }

    #[test]
    fn keeps_the_draft_and_retry_key_if_the_send_cannot_be_confirmed() {
        let mut draft = Compose {
            body: "またね".into(),
            ..Default::default()
        };
        assert!(matches!(draft.input(press(REVIEW)), Edit::Changed));
        assert!(matches!(draft.input(press(SEND)), Edit::Sent(_)));
        draft.queue_send(true);
        let request = draft
            .take_send("papa", || Some("first-key".into()), true)
            .unwrap();
        assert!(matches!(draft.input(press(SEND)), Edit::Unchanged));
        assert!(!draft.finish_send(&SendResult {
            key: "old-key".into(),
            accepted: true
        }));
        assert!(draft.finish_send(&SendResult {
            key: request.retry_key,
            accepted: false
        }));
        assert_eq!(draft.body(), "またね");
        draft.queue_send(true);
        let retry = draft
            .take_send("papa", || panic!("existing key"), true)
            .unwrap();
        assert_eq!(retry.retry_key, "first-key");
        assert_eq!(retry.text, "またね");
    }
}

/// デモ・テスト用の候補。実機では Worker に尋ねる。
pub fn demo_candidates(reading: &str) -> Vec<String> {
    let samples: &[&str] = match reading {
        "きょう" => &["今日", "京"],
        "きょうはたのしかった" => &["今日は楽しかった"],
        "がっこう" => &["学校"],
        "おかえり" => &["お帰り"],
        "こうえん" => &["公園", "講演"],
        "にほん" => &["日本", "二本"],
        "あした" => &["明日"],
        _ => &[],
    };
    samples.iter().map(|value| (*value).into()).collect()
}

pub fn key_rect(index: usize) -> Rect {
    Rect(83 + index % 3 * 102, 165 + index / 3 * 47, 96, 44)
}

fn key_at(point: Point) -> Option<usize> {
    (0..KEYS.len()).find(|&index| key_rect(index).contains(point))
}

fn direction(start: Point, end: Point) -> usize {
    let dx = i64::from(end.x) - i64::from(start.x);
    let dy = i64::from(end.y) - i64::from(start.y);
    if dx.abs().max(dy.abs()) < 14 {
        0
    } else if dx.abs() >= dy.abs() {
        if dx < 0 { 1 } else { 3 }
    } else if dy < 0 {
        2
    } else {
        4
    }
}

fn cycle(body: &mut String) -> bool {
    let Some(previous) = body.chars().next_back() else {
        return false;
    };
    const VARIANTS: [&str; 31] = [
        "あぁ",
        "いぃ",
        "うぅゔ",
        "えぇ",
        "おぉ",
        "かが",
        "きぎ",
        "くぐ",
        "けげ",
        "こご",
        "さざ",
        "しじ",
        "すず",
        "せぜ",
        "そぞ",
        "ただ",
        "ちぢ",
        "つっづ",
        "てで",
        "とど",
        "はばぱ",
        "ひびぴ",
        "ふぶぷ",
        "へべぺ",
        "ほぼぽ",
        "やゃ",
        "ゆゅ",
        "よょ",
        "わゎ",
        "ゐゑ",
        "ゝゞ",
    ];
    for group in VARIANTS {
        if let Some(index) = group.chars().position(|character| character == previous) {
            body.pop();
            body.push(group.chars().cycle().nth(index + 1).unwrap());
            return true;
        }
    }
    false
}
