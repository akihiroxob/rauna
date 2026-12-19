use std::time::SystemTime;

use chrono::{Datelike, Timelike};

use crate::clock::{RaunaDay, japan_time_at, rauna_date, unix_minute};

#[path = "../../../assets/room/schedule.rs"]
mod schedule;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Occupancy {
    Present,
    Empty,
    Sleeping,
}

/// 着ているもの。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Attire {
    Home,
    Pajamas,
    Uniform,
    SummerUniform,
    Outing,
    WinterOuting,
    Dress,
}

/// 部屋での過ごし方。予定がないときは `Free`。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Pastime {
    Free,
    Reading,
    Studying,
    /// 休日の、おやつのあと。
    Afternoon,
}

/// 日課で決まる服の種類。季節と日付で `Attire` を選ぶ。
#[derive(Clone, Copy)]
enum Clothes {
    Home,
    Pajamas,
    Uniform,
    Casual,
}

impl Clothes {
    /// `month` は年渡りの間だけ無い。
    fn on(self, month: Option<u32>, day: i32) -> Attire {
        match self {
            Self::Home => Attire::Home,
            Self::Pajamas => Attire::Pajamas,
            Self::Uniform if month.is_some_and(|month| SUMMER_UNIFORM.contains(&month)) => {
                Attire::SummerUniform
            }
            Self::Uniform => Attire::Uniform,
            Self::Casual if !month.is_some_and(|month| LIGHT_CASUAL.contains(&month)) => {
                Attire::WinterOuting
            }
            Self::Casual if day % 2 == 0 => Attire::Outing,
            Self::Casual => Attire::Dress,
        }
    }
}

/// 夏の制服を着る月。世界設定では未決なので、仮に決めている。
const SUMMER_UNIFORM: std::ops::RangeInclusive<u32> = 6..=9;
/// 冬の上着を着ない月。これも仮に決めている。
const LIGHT_CASUAL: std::ops::RangeInclusive<u32> = 4..=10;

/// 部屋にいるミルナの振る舞い。
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Acting {
    #[default]
    Resting,
    /// 話し終えて、こちらを見ている。
    Attending,
    Thinking,
    Talking,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct RoomState {
    pub occupancy: Occupancy,
    pub attire: Attire,
    pub pastime: Pastime,
    pub night: bool,
}

impl RoomState {
    /// 留守の間と、起こさないように就寝中は、マイクを出さない。
    pub fn shows_mic(self) -> bool {
        self.occupancy == Occupancy::Present
    }

    pub fn at(time: SystemTime) -> Self {
        let Some(local) = unix_minute(time).and_then(japan_time_at) else {
            return Self {
                occupancy: Occupancy::Present,
                attire: Attire::Home,
                pastime: Pastime::Free,
                night: false,
            };
        };
        let weekday = local.weekday().num_days_from_monday() as usize;
        let (_, rauna) = rauna_date(local.date_naive());
        let vacation = match rauna {
            RaunaDay::Month { month, day } => is_vacation(month * 100 + day),
            RaunaDay::YearEnd(_) | RaunaDay::ExtraDay => true,
        };
        let events = schedule::SCHEDULES[if vacation { 7 } else { weekday }];
        let minute = (local.hour() * 60 + local.minute()) as u16;
        let next = events.partition_point(|&(start, ..)| start <= minute);
        let (_, occupancy, clothes, pastime) = events[next - 1];
        let month = match rauna {
            RaunaDay::Month { month, .. } => Some(month),
            RaunaDay::YearEnd(_) | RaunaDay::ExtraDay => None,
        };
        Self {
            occupancy,
            attire: clothes.on(month, local.num_days_from_ce()),
            pastime,
            night: !(6..18).contains(&local.hour()),
        }
    }
}

pub fn preview_background() -> Result<Vec<u8>, &'static str> {
    crate::preview::decode_background(include_bytes!(
        "../../../assets/room/background.rgb565.zlib"
    ))
}

fn is_vacation(date: u32) -> bool {
    schedule::VACATIONS.iter().any(|&(start, end)| {
        if start <= end {
            (start..=end).contains(&date)
        } else {
            date >= start || date <= end
        }
    })
}

#[cfg(test)]
mod tests {
    use std::time::{Duration, UNIX_EPOCH};

    use chrono::DateTime;
    use serde_json::Value;

    use super::*;

    fn state(local: &str) -> RoomState {
        let time = DateTime::parse_from_rfc3339(local).unwrap();
        RoomState::at(UNIX_EPOCH + Duration::from_secs(time.timestamp() as u64))
    }

    fn occupancy(local: &str) -> Occupancy {
        state(local).occupancy
    }

    #[test]
    fn attire_follows_the_times_milna_changes_clothes() {
        use Attire::*;
        for (local, attire) in [
            ("2026-12-14T06:59:00+09:00", Pajamas),
            ("2026-12-14T07:02:00+09:00", Pajamas),
            ("2026-12-14T07:35:00+09:00", Uniform),
            ("2026-12-14T15:14:00+09:00", Home),
            ("2026-12-14T15:40:00+09:00", Home),
            ("2026-12-14T20:10:00+09:00", Pajamas),
            ("2026-12-14T22:00:00+09:00", Pajamas),
            // 休日の日中は私服。夏の2着は1日ごとに替える。
            ("2026-12-19T07:35:00+09:00", Pajamas),
            ("2026-12-19T09:10:00+09:00", WinterOuting),
            ("2026-12-19T15:40:00+09:00", WinterOuting),
            ("2026-12-19T20:40:00+09:00", Pajamas),
            ("2026-12-31T09:10:00+09:00", WinterOuting),
            ("2026-07-04T09:10:00+09:00", Dress),
            ("2026-07-05T08:40:00+09:00", Outing),
            ("2026-07-05T15:40:00+09:00", Outing),
            ("2026-07-06T07:45:00+09:00", SummerUniform),
            ("2026-07-06T15:40:00+09:00", Home),
        ] {
            let state = state(local);
            assert_ne!(state.occupancy, Occupancy::Empty, "{local}");
            assert_eq!(state.attire, attire, "{local}");
        }
    }

    #[test]
    fn pastime_follows_the_plans_in_the_room() {
        use Pastime::*;
        for (local, pastime) in [
            ("2026-12-14T07:35:00+09:00", Free),
            ("2026-12-14T15:14:00+09:00", Free),
            ("2026-12-14T15:36:00+09:00", Studying),
            ("2026-12-14T16:05:00+09:00", Studying),
            ("2026-12-14T20:34:00+09:00", Free),
            ("2026-12-14T20:35:00+09:00", Reading),
            ("2026-12-19T09:10:00+09:00", Reading),
            ("2026-12-19T15:30:00+09:00", Afternoon),
            ("2026-12-20T15:40:00+09:00", Afternoon),
            ("2026-12-31T15:40:00+09:00", Afternoon),
        ] {
            let state = state(local);
            assert_eq!(state.occupancy, Occupancy::Present, "{local}");
            assert_eq!(state.pastime, pastime, "{local}");
        }
    }

    #[test]
    fn occupancy_follows_the_school_day_across_boundaries() {
        use Occupancy::*;
        assert_eq!(occupancy("2026-12-14T06:59:00+09:00"), Sleeping);
        assert_eq!(occupancy("2026-12-14T07:00:00+09:00"), Present);
        assert_eq!(occupancy("2026-12-14T12:00:00+09:00"), Empty);
        assert_eq!(occupancy("2026-12-14T15:14:00+09:00"), Present);
        assert_eq!(occupancy("2026-12-14T15:21:00+09:00"), Empty);
        assert_eq!(occupancy("2026-12-14T20:40:00+09:00"), Present);
        assert_eq!(occupancy("2026-12-14T21:00:00+09:00"), Sleeping);
    }

    /// Worker と共有する予定表と試験データ。
    #[test]
    fn the_room_follows_the_plan_shared_with_the_worker() {
        let plan: Value =
            serde_json::from_str(include_str!("../../../assets/schedule/milna-plan.json")).unwrap();
        let cases: Vec<Value> =
            serde_json::from_str(include_str!("../../../tests/fixtures/milna-plan.json")).unwrap();
        assert!(!cases.is_empty());
        for case in &cases {
            let japan = case["japan"].as_str().unwrap();
            let time = DateTime::parse_from_rfc3339(japan).unwrap();
            let epoch = DateTime::parse_from_rfc3339("2026-01-01T00:00:00+09:00").unwrap();
            assert_eq!(
                (time - epoch).num_seconds(),
                case["worldSeconds"],
                "{japan}"
            );

            let day = plan["days"][case["day"].as_str().unwrap()]
                .as_array()
                .unwrap();
            let minute = time.hour() * 60 + time.minute();
            let next =
                day.partition_point(|event| event["start"].as_u64().unwrap() <= minute.into());
            let event = &day[next - 1];
            assert_eq!(event["id"], case["event"], "{japan}");
            assert_eq!(event["place"], case["place"], "{japan}");
            assert_eq!(event["wear"], case["wear"], "{japan}");

            // その日の予定が、終日、部屋の表示と揃う。
            let midnight =
                time - chrono::TimeDelta::seconds(time.num_seconds_from_midnight().into());
            for minute in 0..24 * 60 {
                let next = day.partition_point(|event| event["start"].as_u64().unwrap() <= minute);
                let event = &day[next - 1];
                let at = midnight + chrono::TimeDelta::minutes(minute as i64);
                let room = RoomState::at(UNIX_EPOCH + Duration::from_secs(at.timestamp() as u64));
                let expected = match (event["id"].as_str(), event["place"].as_str()) {
                    (Some("bedtime"), _) => Occupancy::Sleeping,
                    (_, Some("home-2f/milna")) => Occupancy::Present,
                    _ => Occupancy::Empty,
                };
                assert_eq!(room.occupancy, expected, "{japan}, minute {minute}");
                let wear = match room.attire {
                    Attire::Home => "home",
                    Attire::Pajamas => "pajamas",
                    Attire::Uniform | Attire::SummerUniform => "uniform",
                    Attire::Outing | Attire::WinterOuting | Attire::Dress => "casual",
                };
                assert_eq!(event["wear"], wear, "{japan}, minute {minute}");
            }
            let room = match state(japan).occupancy {
                Occupancy::Present => "present",
                Occupancy::Empty => "empty",
                Occupancy::Sleeping => "sleeping",
            };
            assert_eq!(case["room"], room, "{japan}");
        }
    }

    #[test]
    fn the_route_and_school_breaks_use_the_world_schedule() {
        use Occupancy::*;
        assert_eq!(occupancy("2026-12-15T15:14:00+09:00"), Empty);
        assert_eq!(occupancy("2026-12-15T15:32:00+09:00"), Present);
        assert_eq!(occupancy("2026-12-17T09:00:00+09:00"), Present);
        assert_eq!(occupancy("2026-12-31T09:00:00+09:00"), Present);
    }

    #[test]
    fn the_microphone_is_hidden_while_milna_is_out_or_asleep() {
        for (occupancy, shown) in [
            (Occupancy::Present, true),
            (Occupancy::Sleeping, false),
            (Occupancy::Empty, false),
        ] {
            let state = RoomState {
                occupancy,
                attire: Attire::Home,
                pastime: Pastime::Free,
                night: false,
            };
            assert_eq!(state.shows_mic(), shown);
        }
    }
}
