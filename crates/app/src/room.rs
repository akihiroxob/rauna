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
        let next = events.partition_point(|&(start, _)| start <= minute);
        Self {
            occupancy: events[next - 1].1,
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

    use super::*;

    fn occupancy(local: &str) -> Occupancy {
        let time = DateTime::parse_from_rfc3339(local).unwrap();
        RoomState::at(UNIX_EPOCH + Duration::from_secs(time.timestamp() as u64)).occupancy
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
                night: false,
            };
            assert_eq!(state.shows_mic(), shown);
        }
    }
}
