//! Wi-Fi なしでミルナと遊ぶ、3×4マスの将棋。

mod art;
mod finale;
pub mod opponent;
pub mod play;
pub mod rules;

use std::time::{Duration, Instant};

use art::{Art, LEFT_BUTTON, Mark, NEXT_BUTTON, RIGHT_BUTTON};
use finale::Finale;
use opponent::{Dice, Strength};
use play::{Match, Record, SAVED};
use rules::{Ending, Kind, Move, Piece, Position, SQUARES, Side, Source};

use crate::{
    inbox::{
        bitmap::{rectangle, rounded},
        compose::Rect,
    },
    talk::{
        art::{GOLD, INK, MUTED, back_tapped},
        text,
    },
    ui::Release,
};

/// すぐに指し返すと、どこが動いたか分かりにくい。
const THINKING: Duration = Duration::from_millis(1100);
const HELP_PAGES: usize = 6;
const LEVELS: [&str; 3] = ["やさしい", "ふつう", "強い"];

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Scene {
    Menu,
    Help(usize),
    Board,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Entry {
    Continue,
    Start(Strength),
    Help,
}

pub struct View {
    art: Art,
    scene: Scene,
    record: Record,
    stored: [u8; SAVED],
    game: Option<Match>,
    selected: Option<Source>,
    /// ミルナが指す時刻。
    reply_at: Option<Instant>,
    finale: Option<Finale>,
    words: &'static str,
    dice: Dice,
    dirty: bool,
}

impl View {
    /// `saved` は前に残した記録。`seed` はミルナの手を毎回変えるための値。
    pub fn open(saved: &[u8], seed: u32) -> Self {
        let record = Record::decode(saved);
        Self {
            art: Art::default(),
            scene: if record.taught {
                Scene::Menu
            } else {
                Scene::Help(0)
            },
            stored: record.encode(),
            game: record.saved_match(),
            record,
            selected: None,
            reply_at: None,
            finale: None,
            words: "",
            dice: Dice::new(seed),
            dirty: true,
        }
    }

    /// 前に渡したあとで記録が変わっていれば、残す内容を返す。
    pub fn take_save(&mut self) -> Option<[u8; SAVED]> {
        let bytes = self.record.encode();
        (bytes != self.stored).then(|| {
            self.stored = bytes;
            bytes
        })
    }

    /// 部屋へ戻るときに `true` を返す。
    pub fn update(&mut self, release: Option<Release>, now: Instant) -> bool {
        if self.reply_at.is_some_and(|at| now >= at) {
            self.reply_at = None;
            self.reply(now);
        }
        self.dirty |= self
            .finale
            .as_mut()
            .is_some_and(|finale| finale.update(now));
        let Some(release) = release else {
            return false;
        };
        match self.scene {
            Scene::Menu => {
                if back_tapped(release) || swiped_back(release) {
                    return true;
                }
                let chosen = self
                    .entries()
                    .into_iter()
                    .find(|(_, rect)| rect.button_tap(release));
                if let Some((entry, _)) = chosen {
                    self.enter(entry);
                }
            }
            Scene::Help(page) => {
                if NEXT_BUTTON.button_tap(release) {
                    self.scene = if page + 1 < HELP_PAGES {
                        Scene::Help(page + 1)
                    } else {
                        self.record.taught = true;
                        Scene::Menu
                    };
                    self.dirty = true;
                } else if back_tapped(release) || swiped_back(release) {
                    if page == 0 && !self.record.taught {
                        return true;
                    }
                    self.scene = page.checked_sub(1).map_or(Scene::Menu, Scene::Help);
                    self.dirty = true;
                }
            }
            Scene::Board => self.touch_board(release, now),
        }
        false
    }

    fn enter(&mut self, entry: Entry) {
        self.dirty = true;
        self.selected = None;
        self.finale = None;
        match entry {
            Entry::Help => self.scene = Scene::Help(0),
            Entry::Continue => {
                self.scene = Scene::Board;
                self.say_turn("続きだね！");
            }
            Entry::Start(strength) => {
                self.game = Some(Match::new(strength));
                self.scene = Scene::Board;
                self.words = "先にどうぞ！";
                self.keep();
            }
        }
    }

    fn touch_board(&mut self, release: Release, now: Instant) {
        let Some(game) = self.game.as_mut() else {
            return;
        };
        let ended = game.ending().is_some();
        // 盤の端を押したつもりの指を、下のボタンに渡さない。
        let source = source_at(game.position(), release);
        // 演出の間は盤が見えていないので、ボタンだけを受け付ける。
        let target = art::square_at(release.end).filter(|_| !ended);
        if target.is_none() && LEFT_BUTTON.button_tap(release) {
            if std::mem::take(&mut self.reply_at).is_some() {
                // ミルナが指す前にやめたら、自分の番まで戻しておく。
                game.undo();
            }
            if ended {
                self.game = None;
                self.finale = None;
            }
            self.scene = Scene::Menu;
            self.selected = None;
            self.dirty = true;
            return;
        }
        if target.is_none() && RIGHT_BUTTON.button_tap(release) {
            if ended {
                let strength = game.strength();
                self.enter(Entry::Start(strength));
            } else if game.can_undo() {
                game.undo();
                self.reply_at = None;
                self.selected = None;
                self.dirty = true;
                self.keep();
                self.say_turn("もどしたよ！");
            }
            return;
        }
        if ended || self.reply_at.is_some() {
            return;
        }
        let previous = self.selected;
        let dragged = !release.near_tap;
        // 指で引っぱって動かすことも、2回のタップで動かすこともできる。
        let from = if dragged { source } else { previous };
        if let Some(next) = from.zip(target).map(|(from, to)| Move { from, to })
            && let captured = game.position().captures(next).is_some()
            && game.play(next)
        {
            self.selected = None;
            self.dirty = true;
            if let Some(ending) = game.ending() {
                self.finish(ending, now);
            } else {
                self.reply_at = Some(now + THINKING);
                self.words = if captured {
                    "あっ、取られた！"
                } else {
                    "うーん…"
                };
            }
            return;
        }
        if !dragged {
            self.selected = source.filter(|_| source != previous);
            self.dirty |= self.selected != previous;
        }
    }

    fn reply(&mut self, now: Instant) {
        let Some(game) = self.game.as_mut() else {
            return;
        };
        let Some(next) = opponent::choose(game.position(), game.strength(), &mut self.dice) else {
            return;
        };
        let captured = game.position().captures(next).is_some();
        game.play(next);
        self.dirty = true;
        if let Some(ending) = game.ending() {
            self.finish(ending, now);
        } else {
            self.keep();
            self.say_turn(if captured {
                "もらっちゃった！"
            } else {
                "どうぞ！"
            });
        }
    }

    /// 子どもの番の言葉。ねこがねらわれていれば、それを先に知らせる。
    fn say_turn(&mut self, words: &'static str) {
        let danger = self
            .game
            .as_ref()
            .is_some_and(|game| game.position().cat_in_danger(Side::Child));
        self.words = if danger {
            "ねこが危ないよ！"
        } else {
            words
        };
    }

    fn finish(&mut self, ending: Ending, now: Instant) {
        self.finale = Some(Finale::new(ending, now));
        self.words = match ending {
            Ending::Caught(Side::Child) => "負けたー！強いね！",
            Ending::Reached(Side::Child) => "ゴールだ！負けたー",
            Ending::Caught(Side::Milna) => "わたしの勝ちー！",
            Ending::Reached(Side::Milna) => "ゴール！勝ったよ！",
            Ending::Draw => "引き分けだね！",
        };
        self.record.game = None;
    }

    /// 眠っても続けられるように、子どもの番の形を残す。
    fn keep(&mut self) {
        self.record.game = self
            .game
            .as_ref()
            .map(|game| (game.strength(), *game.position()));
    }

    fn entries(&self) -> Vec<(Entry, Rect)> {
        let saved = self.game.is_some().then_some(Entry::Continue);
        let entries = saved
            .into_iter()
            .chain(Strength::ALL.map(Entry::Start))
            .chain([Entry::Help]);
        let top = if saved.is_some() { 106 } else { 124 };
        entries
            .enumerate()
            .map(|(row, entry)| (entry, Rect(103, top + row * 56, 260, 46)))
            .collect()
    }

    /// 前回から変わったときだけ、画面全体の RGB565 を返す。
    pub fn draw(&mut self) -> Option<Vec<u8>> {
        if !std::mem::take(&mut self.dirty) {
            return None;
        }
        let mut frame = self.art.frame();
        match self.scene {
            Scene::Menu => self.draw_menu(&mut frame),
            Scene::Help(page) => self.draw_help(&mut frame, page),
            Scene::Board => {
                let mut finale = self.finale.take();
                match finale.as_mut().filter(|finale| finale.is_showing()) {
                    Some(finale) => {
                        let words = self.words;
                        frame = finale.draw(
                            || {
                                self.draw_board(&mut frame);
                                frame
                            },
                            words,
                        );
                        self.draw_buttons(&mut frame);
                    }
                    None => {
                        text::centered(&mut frame, 50, self.words, INK);
                        self.draw_board(&mut frame);
                        self.draw_buttons(&mut frame);
                    }
                }
                self.finale = finale;
            }
        }
        Some(frame)
    }

    fn draw_menu(&self, frame: &mut [u8]) {
        text::centered(frame, 72, "ミルナとしょうぎ", INK);
        rectangle(frame, 128, 88, 210, 1, GOLD);
        art::back(frame);
        for (entry, rect) in self.entries() {
            let main = entry == Entry::Continue;
            let (fill, ink) = if main {
                (GOLD, art::BUTTON_INK)
            } else {
                (0x3288, INK)
            };
            rounded(frame, rect, 13, fill, 0, 0..466);
            let baseline = rect.1 + 31;
            let label = match entry {
                Entry::Continue => "続きから",
                Entry::Start(strength) => LEVELS[strength as usize],
                Entry::Help => "遊び方",
            };
            text::at(frame, rect.0 + 20, baseline, label, ink);
        }
    }

    fn draw_board(&self, frame: &mut [u8]) {
        let Some(game) = &self.game else {
            return;
        };
        let position = game.position();
        let targets: Vec<_> = position
            .moves()
            .into_iter()
            .filter(|next| Some(next.from) == self.selected)
            .map(|next| next.to)
            .collect();
        let childs_turn = game.ending().is_none() && position.turn() == Side::Child;
        let danger = position
            .cat(Side::Child)
            .filter(|_| childs_turn && position.cat_in_danger(Side::Child));
        let moved = game.last().map(|last| (last.from, last.to));
        for square in 0..SQUARES {
            let mark = if self.selected == Some(Source::Square(square)) {
                Mark::Selected
            } else if targets.contains(&square) {
                Mark::Target
            } else if danger == Some(square) {
                Mark::Danger
            } else if moved.is_some_and(|(from, to)| from == Source::Square(square) || to == square)
            {
                Mark::Last
            } else {
                Mark::None
            };
            self.art.square(frame, square, position.piece(square), mark);
        }
        for side in [Side::Child, Side::Milna] {
            for kind in Kind::HELD {
                let selected = side == Side::Child && self.selected == Some(Source::Hand(kind));
                self.art
                    .hand(frame, side, kind, position.held(side, kind), selected);
            }
        }
    }

    fn draw_buttons(&self, frame: &mut [u8]) {
        let Some(game) = &self.game else {
            return;
        };
        art::button(frame, LEFT_BUTTON, "やめる", false);
        if game.ending().is_some() {
            art::button(frame, RIGHT_BUTTON, "もう一回", true);
        } else if game.can_undo() {
            art::button(frame, RIGHT_BUTTON, "もどす", false);
        }
    }

    fn draw_help(&self, frame: &mut [u8], page: usize) {
        use Kind::*;
        let piece = |frame: &mut [u8], x, y, side, kind| {
            self.art.piece(frame, x, y, Piece { side, kind });
        };
        let lines: &[&str] = match page {
            0 => {
                piece(frame, 195, 150, Side::Milna, Cat);
                piece(frame, 195, 236, Side::Child, Bear);
                text::centered(frame, 344, "黄色が自分、青がミルナ", MUTED);
                &["相手のねこを", "つかまえたら勝ち！"]
            }
            1 => {
                text::centered(frame, 58, "しるしの方に動けるよ", INK);
                for (row, (kind, name, how)) in [
                    (Cat, "ねこ（王さま）", "どこでも1マス"),
                    (Rabbit, "うさぎ", "ななめに1マス"),
                    (Bear, "くま", "前後左右に1マス"),
                    (Acorn, "どんぐり", "前にだけ1マス"),
                ]
                .into_iter()
                .enumerate()
                {
                    let y = 72 + row * 78;
                    piece(frame, 84, y, Side::Child, kind);
                    text::at(frame, 176, y + 34, name, GOLD);
                    text::at(frame, 176, y + 62, how, INK);
                }
                &[]
            }
            2 => {
                piece(frame, 108, 190, Side::Child, Acorn);
                text::centered(frame, 236, "→", GOLD);
                piece(frame, 282, 190, Side::Child, Squirrel);
                text::centered(frame, 320, "動ける方が増えるよ", MUTED);
                &["どんぐりは一番おくで", "りすになるよ"]
            }
            3 => {
                piece(frame, 108, 190, Side::Milna, Rabbit);
                text::centered(frame, 236, "→", GOLD);
                piece(frame, 282, 190, Side::Child, Rabbit);
                text::centered(frame, 316, "自分の番に、好きな", INK);
                text::centered(frame, 346, "空いたマスに置けるよ", INK);
                &["つかまえたこまは", "仲間になるよ"]
            }
            4 => {
                piece(frame, 195, 160, Side::Child, Cat);
                text::centered(frame, 290, "でも、すぐつかまる", MUTED);
                text::centered(frame, 320, "ところはだめだよ", MUTED);
                &["自分のねこが", "一番おくに行っても勝ち！"]
            }
            _ => {
                text::centered(frame, 190, "こまをタッチすると、", INK);
                text::centered(frame, 220, "行けるマスが分かるよ", INK);
                text::centered(frame, 280, "間違えたときは", INK);
                text::centered(frame, 310, "「もどす」を押してね", INK);
                &["動かし方"]
            }
        };
        for (row, line) in lines.iter().enumerate() {
            text::centered(frame, 84 + row * 32, line, GOLD);
        }
        if page > 0 || self.record.taught {
            art::back(frame);
        }
        art::pages(frame, page, HELP_PAGES);
        let label = if page + 1 < HELP_PAGES {
            "次へ"
        } else {
            "わかった！"
        };
        art::button(frame, NEXT_BUTTON, label, true);
    }
}

/// 子どもが動かせる駒。盤の上の自分の駒か、持ち駒。
fn source_at(position: &Position, release: Release) -> Option<Source> {
    if position.turn() != Side::Child {
        return None;
    }
    if let Some(square) = art::square_at(release.start) {
        return position
            .piece(square)
            .filter(|piece| piece.side == Side::Child)
            .map(|_| Source::Square(square));
    }
    Kind::HELD
        .into_iter()
        .enumerate()
        .find(|&(slot, kind)| {
            position.held(Side::Child, kind) > 0 && art::hand_rect(slot).contains(release.start)
        })
        .map(|(_, kind)| Source::Hand(kind))
}

/// 左端から右へはらう、ほかの画面と同じ戻り方。
fn swiped_back(release: Release) -> bool {
    let (dx, dy) = (
        release.end.x - release.start.x,
        release.end.y - release.start.y,
    );
    release.start.x < 140 && dx >= 80 && dx * 2 >= dy.abs() * 3
}

#[cfg(test)]
mod tests;
