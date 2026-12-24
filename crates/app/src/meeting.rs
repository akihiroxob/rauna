//! 初めて蓋を開けたときに、ミルナがこちらに気づいて声をかけるまでの流れ。

use std::time::{Duration, Instant};

use crate::room::{Occupancy, Pastime, RoomState};

/// 部屋が映ってから、ミルナが気づくまでの時間。
const NOTICE_AFTER: Duration = Duration::from_secs(4);

/// 吹き出し1ページずつの言葉。通信できなくても話せるように、端末に持つ。
/// 漢字は小学2年生までに習うものだけにする。
/// 最後に呼び名を聞く。答えは最初の会話として Worker に届き、Worker が呼び名として覚える。
pub const WORDS: [&str; 4] = [
    "あれ？　かがみが\n光ってる……！",
    "わあ、だれかいる！\nわたし、ミルナ。\nラウナにすんでるの。",
    "えへへ、\nちょっとドキドキする。",
    NICKNAME_QUESTION,
];

/// 呼び名を聞く言葉。Worker の `nicknameQuestion` と同じ文にする。
pub const NICKNAME_QUESTION: &str = "ねえ、あなたのこと、\nなんてよんだらいい？";

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Cue {
    /// していることをやめて、こちらへ来る。
    Notice,
    /// `WORDS` を話す。
    Speak,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Stage {
    /// まだ気づいていない。部屋が映った時刻を持つ。
    Unaware(Option<Instant>),
    Coming,
    Speaking,
    Met,
}

pub struct Meeting {
    stage: Stage,
    /// 初めて会う間の部屋。日課の時刻が来ても、次に眠るまで出かけない。
    room: Option<RoomState>,
}

impl Meeting {
    pub fn new(first: bool) -> Self {
        Self {
            stage: if first {
                Stage::Unaware(None)
            } else {
                Stage::Met
            },
            room: None,
        }
    }

    /// 声をかけ終えるまで。この間はマイクを出さず、触れても呼ばない。
    pub fn is_pending(&self) -> bool {
        self.stage != Stage::Met
    }

    /// 日課では留守や就寝中でも、初めて会うときは起きて部屋にいる。
    pub fn room(&mut self, scheduled: RoomState) -> RoomState {
        if matches!(self.stage, Stage::Unaware(None)) {
            self.room = Some(if scheduled.occupancy == Occupancy::Present {
                scheduled
            } else {
                RoomState {
                    occupancy: Occupancy::Present,
                    pastime: Pastime::Free,
                    ..scheduled
                }
            });
        }
        self.room.map_or(scheduled, |room| RoomState {
            night: scheduled.night,
            ..room
        })
    }

    /// 部屋を映している間に呼ぶ。`nearby` は、ミルナが手前に来て待っているか。
    pub fn update(&mut self, touched: bool, nearby: bool, now: Instant) -> Option<Cue> {
        match self.stage {
            Stage::Unaware(since) => {
                let since = since.unwrap_or(now);
                // 触れると鏡の縁が光るので、すぐに気づく。
                if touched || now.duration_since(since) >= NOTICE_AFTER {
                    self.stage = Stage::Coming;
                    return Some(Cue::Notice);
                }
                self.stage = Stage::Unaware(Some(since));
                None
            }
            Stage::Coming if nearby => {
                self.stage = Stage::Speaking;
                Some(Cue::Speak)
            }
            _ => None,
        }
    }

    /// 最後のページを閉じたときに呼ぶ。初めて会い終えたら `true` を返す。
    pub fn finish(&mut self) -> bool {
        let finished = self.stage == Stage::Speaking;
        if finished {
            self.stage = Stage::Met;
        }
        finished
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn the_worker_records_the_same_nickname_question() {
        let worker = include_str!("../../../workers/milna/src/application/nickname.ts");
        assert!(worker.contains(&format!("\"{}\"", super::NICKNAME_QUESTION.replace('\n', ""))));
    }

    use super::*;
    use crate::room::Attire;

    fn scheduled(occupancy: Occupancy, attire: Attire) -> RoomState {
        RoomState {
            occupancy,
            attire,
            pastime: Pastime::Free,
            night: true,
        }
    }

    #[test]
    fn milna_notices_comes_and_speaks_once() {
        let start = Instant::now();
        let mut meeting = Meeting::new(true);
        assert_eq!(meeting.update(false, false, start), None);
        let notices = start + NOTICE_AFTER;
        assert_eq!(meeting.update(false, false, notices), Some(Cue::Notice));
        assert_eq!(meeting.update(true, false, notices), None);
        assert!(!meeting.finish());
        assert_eq!(meeting.update(false, true, notices), Some(Cue::Speak));
        assert_eq!(meeting.update(false, true, notices), None);
        assert!(meeting.is_pending());
        assert!(meeting.finish());
        assert!(!meeting.is_pending() && !meeting.finish());
        assert_eq!(meeting.update(true, true, notices), None);

        let mut touched = Meeting::new(true);
        assert_eq!(touched.update(true, false, start), Some(Cue::Notice));
    }

    #[test]
    fn milna_is_awake_in_the_room_until_the_first_visit_ends() {
        let now = Instant::now();
        for occupancy in [Occupancy::Sleeping, Occupancy::Empty] {
            let asleep = scheduled(occupancy, Attire::Pajamas);
            let mut meeting = Meeting::new(true);
            let room = meeting.room(asleep);
            assert_eq!(room.occupancy, Occupancy::Present);
            assert_eq!((room.attire, room.night), (Attire::Pajamas, true));
            meeting.update(true, false, now);
            meeting.update(false, true, now);
            meeting.finish();
            // 話したあとに着替えや外出の時刻が来ても、そのまま部屋にいる。
            let next = RoomState {
                night: false,
                ..scheduled(Occupancy::Empty, Attire::Home)
            };
            let room = meeting.room(next);
            assert_eq!(
                (room.occupancy, room.attire),
                (Occupancy::Present, Attire::Pajamas)
            );
            assert!(!room.night);
            // 次に開いたときは、日課に戻る。
            assert_eq!(Meeting::new(false).room(next), next);
        }
    }
}
