use std::time::{SystemTime, UNIX_EPOCH};

use chrono::{DateTime, Datelike, FixedOffset, NaiveDate, Timelike};

use crate::preview::draw_tinted_mask;
use crate::ui::DISPLAY_SIZE;
use crate::wifi::Wifi;

const JAPAN_TIME: &[u8] = include_bytes!("../../../assets/ui/clock-digits.bin");
const JAPAN_DATE: &[u8] = include_bytes!("../../../assets/ui/clock-date.bin");
const PERCENT: &[u8] = include_bytes!("../../../assets/ui/clock-percent.bin");
const JAPAN_WEEKDAYS: &[u8] = include_bytes!("../../../assets/ui/clock-weekdays.bin");
const YEAR_END_LABELS: &[u8] = include_bytes!("../../../assets/ui/clock-year-end.bin");
const ELA_TIME: &[u8] = include_bytes!("../../../assets/ui/clock-ela-time.bin");
const ELA_DATE: &[u8] = include_bytes!("../../../assets/ui/clock-ela-date.bin");
const ELA_LABELS: &[u8] = include_bytes!("../../../assets/ui/clock-ela-labels.bin");
const STATUS_ICONS: &[u8] = include_bytes!("../../../assets/ui/clock-status.bin");

const ELA_GOLD: u16 = rgb(237, 223, 185);
const JAPAN_WHITE: u16 = rgb(237, 241, 232);
const DATE_INK: u16 = rgb(200, 213, 201);
const WEEKDAY_INK: u16 = rgb(165, 196, 176);
const STATUS_INK: u16 = rgb(207, 189, 150);
const LOW_BATTERY: u16 = rgb(229, 136, 129);

// Provisional simultaneous new moons at 2026-01-01 00:00 JST.
const RAUNA_NEW_MOON: i64 = 29_453_220;
// U.S. Naval Observatory new moon, 2026-12-09 00:52 UT.
const JAPAN_NEW_MOON: i64 = 29_946_292;
const MINUTES_PER_DAY: f64 = 1440.0;

const JAPAN_ANCHOR_YEAR: i32 = 2026;
const RAUNA_ANCHOR_YEAR: i32 = 2460;
const DAYS_PER_MONTH: u32 = 30;
const DAYS_IN_MONTHS: u32 = 12 * DAYS_PER_MONTH;

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum RaunaDay {
    Month { month: u32, day: u32 },
    YearEnd(u32),
    ExtraDay,
}

pub(crate) fn rauna_date(japan: NaiveDate) -> (i32, RaunaDay) {
    let year = RAUNA_ANCHOR_YEAR + (japan.year() - JAPAN_ANCHOR_YEAR);
    let offset = japan.ordinal0();
    let leap = u32::from(japan.leap_year());
    let day = if offset < DAYS_IN_MONTHS {
        RaunaDay::Month {
            month: offset / DAYS_PER_MONTH + 1,
            day: offset % DAYS_PER_MONTH + 1,
        }
    } else if offset == DAYS_IN_MONTHS && leap == 1 {
        RaunaDay::ExtraDay
    } else {
        RaunaDay::YearEnd(offset - DAYS_IN_MONTHS + 1 - leap)
    };
    (year, day)
}

pub(crate) fn unix_minute(now: SystemTime) -> Option<i64> {
    let elapsed = now.duration_since(UNIX_EPOCH).ok()?;
    i64::try_from(elapsed.as_secs() / 60).ok()
}

pub(crate) fn japan_time_at(unix_minute: i64) -> Option<DateTime<FixedOffset>> {
    let jst = FixedOffset::east_opt(9 * 60 * 60).unwrap();
    DateTime::from_timestamp_secs(unix_minute.checked_mul(60)?).map(|utc| utc.with_timezone(&jst))
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub struct Face {
    unix_minute: Option<i64>,
    wifi_connected: bool,
    battery: Option<u8>,
}

impl Face {
    pub fn new(now: Option<SystemTime>, wifi: &Wifi) -> Self {
        Self {
            unix_minute: now.and_then(unix_minute),
            wifi_connected: wifi.is_connected(),
            battery: None,
        }
    }

    pub fn with_battery(mut self, percent: Option<u8>) -> Self {
        self.battery = percent.map(|value| value.min(100));
        self
    }

    fn japan_time(self) -> Option<DateTime<FixedOffset>> {
        self.unix_minute.and_then(japan_time_at)
    }

    pub(crate) fn draw(self, frame: &mut [u8]) {
        let local = self.japan_time();
        let time = local.map_or_else(
            || "--:--".into(),
            |date| format!("{:02}:{:02}", date.hour(), date.minute()),
        );
        label::<64, 26>(frame, (233, 53), ELA_LABELS, 7, WEEKDAY_INK);
        label::<64, 26>(frame, (319, 196), ELA_LABELS, 8, ELA_GOLD);
        label::<64, 26>(frame, (373, 196), ELA_LABELS, 9, rgb(171, 197, 212));
        text::<36, 64>(frame, (233, 100), ELA_TIME, "0123456789:-", &time, ELA_GOLD);
        text::<42, 68>(
            frame,
            (233, 274),
            JAPAN_TIME,
            "0123456789:-",
            &time,
            JAPAN_WHITE,
        );

        if let Some(date) = local {
            let weekday = date.weekday().num_days_from_monday() as usize;
            let (year, day) = rauna_date(date.date_naive());
            match day {
                RaunaDay::Month { month, day } => {
                    text::<12, 22>(
                        frame,
                        (184, 165),
                        ELA_DATE,
                        "0123456789·",
                        &format!("{year:04}·{month:02}·{day:02}"),
                        ELA_GOLD,
                    );
                }
                RaunaDay::YearEnd(day) => {
                    text::<12, 22>(
                        frame,
                        (145, 165),
                        ELA_DATE,
                        "0123456789·",
                        &format!("{year:04}"),
                        ELA_GOLD,
                    );
                    label::<64, 24>(frame, (201, 164), YEAR_END_LABELS, 0, DATE_INK);
                    text::<12, 22>(
                        frame,
                        (235, 165),
                        ELA_DATE,
                        "0123456789·",
                        &day.to_string(),
                        ELA_GOLD,
                    );
                }
                RaunaDay::ExtraDay => {
                    text::<12, 22>(
                        frame,
                        (150, 165),
                        ELA_DATE,
                        "0123456789·",
                        &format!("{year:04}"),
                        ELA_GOLD,
                    );
                    label::<64, 24>(frame, (210, 164), YEAR_END_LABELS, 1, DATE_INK);
                }
            }
            label::<64, 26>(frame, (184, 192), ELA_LABELS, weekday, WEEKDAY_INK);

            text::<12, 22>(
                frame,
                (184, 341),
                JAPAN_DATE,
                "0123456789·",
                &format!("{:04}·{:02}·{:02}", date.year(), date.month(), date.day()),
                DATE_INK,
            );
            label::<64, 24>(frame, (184, 367), JAPAN_WEEKDAYS, weekday, WEEKDAY_INK);
        }

        let rauna_moon = |days| {
            self.unix_minute
                .map(|minute| cycle(minute, RAUNA_NEW_MOON, days))
        };
        moon(
            frame,
            (319, 180),
            16,
            rgb(226, 214, 183),
            rauna_moon(31.15751),
        );
        moon(
            frame,
            (373, 180),
            12,
            rgb(173, 196, 209),
            rauna_moon(10.68105),
        );
        moon(
            frame,
            (345, 354),
            17,
            rgb(221, 225, 214),
            self.unix_minute
                .map(|minute| cycle(minute, JAPAN_NEW_MOON, 29.53059)),
        );

        label::<32, 28>(frame, (195, 408), STATUS_ICONS, 0, STATUS_INK);
        if !self.wifi_connected {
            label::<32, 28>(frame, (195, 408), STATUS_ICONS, 1, STATUS_INK);
        }
        let color = if self.battery.is_some_and(|percent| percent <= 15) {
            LOW_BATTERY
        } else {
            STATUS_INK
        };
        label::<32, 28>(frame, (268, 406), STATUS_ICONS, 2, color);
        if let Some(percent) = self.battery {
            for index in 0..5 {
                let x = 256 + index * 4;
                let segment = if index < usize::from(percent.div_ceil(20)) {
                    color
                } else {
                    rgb(63, 70, 49)
                };
                for y in 418..424 {
                    for x in x..x + 3 {
                        pixel(frame, x, y, segment);
                    }
                }
            }
        }
        let percent = self
            .battery
            .map_or_else(|| "--%".to_owned(), |value| format!("{value}%"));
        text::<8, 16>(frame, (266, 429), PERCENT, "0123456789%-", &percent, color);
    }
}

fn text<const W: usize, const H: usize>(
    frame: &mut [u8],
    (x, y): (usize, usize),
    atlas: &[u8],
    glyphs: &str,
    text: &str,
    color: u16,
) {
    // The middle dot is narrower than a digit in both date atlases.
    let advance = |character| if character == '·' { W / 2 } else { W };
    let mut left = x - text.chars().map(advance).sum::<usize>() / 2;
    for character in text.chars() {
        let width = advance(character);
        if let Some(glyph) = glyphs.chars().position(|item| item == character) {
            label::<W, H>(frame, (left + width / 2, y), atlas, glyph, color);
        }
        left += width;
    }
}

fn label<const W: usize, const H: usize>(
    frame: &mut [u8],
    (x, y): (usize, usize),
    atlas: &[u8],
    index: usize,
    color: u16,
) {
    let size = W * H;
    draw_tinted_mask::<W>(
        frame,
        x - W / 2,
        y,
        &atlas[index * size..(index + 1) * size],
        color,
    );
}

fn cycle(minute: i64, epoch: i64, days: f64) -> f64 {
    ((minute - epoch) as f64 / (days * MINUTES_PER_DAY)).rem_euclid(1.0)
}

fn moon(frame: &mut [u8], (cx, cy): (usize, usize), radius: i32, light: u16, phase: Option<f64>) {
    let dark = rgb(52, 69, 59);
    let r2 = radius * radius;
    let terminator = phase.map(|phase| (phase * std::f64::consts::TAU).cos());
    for y in -radius..=radius {
        let span = f64::from(r2 - y * y).sqrt();
        for x in -(span as i32)..=span as i32 {
            let edge = x * x + y * y > (radius - 1) * (radius - 1);
            let color = match (phase, terminator) {
                (Some(phase), Some(term)) if phase <= 0.5 && f64::from(x) > span * term => light,
                (Some(phase), Some(term)) if phase > 0.5 && f64::from(x) < -span * term => light,
                (None, _) if edge => light,
                _ => dark,
            };
            pixel(
                frame,
                (cx as i32 + x) as usize,
                (cy as i32 + y) as usize,
                color,
            );
        }
    }
}

const fn rgb(r: u16, g: u16, b: u16) -> u16 {
    ((r >> 3) << 11) | ((g >> 2) << 5) | (b >> 3)
}

fn pixel(frame: &mut [u8], x: usize, y: usize, color: u16) {
    let offset = (y * DISPLAY_SIZE as usize + x) * 2;
    frame[offset..offset + 2].copy_from_slice(&color.to_le_bytes());
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::{NaiveDate, Weekday};
    use std::time::Duration;

    #[test]
    fn japan_date_and_weekday_advance_at_jst_midnight() {
        let wifi = Wifi::default();
        let utc = NaiveDate::from_ymd_opt(2024, 2, 29)
            .unwrap()
            .and_hms_opt(14, 59, 0)
            .unwrap()
            .and_utc();
        let instant = UNIX_EPOCH + Duration::from_secs(utc.timestamp() as u64);
        let before = Face::new(Some(instant), &wifi);
        assert!(before == Face::new(Some(instant + Duration::from_secs(59)), &wifi));
        let after = Face::new(Some(instant + Duration::from_secs(60)), &wifi);
        assert!(before != after);
        let before = before.japan_time().unwrap();
        let after = after.japan_time().unwrap();
        assert_eq!(
            (before.hour(), before.minute(), before.weekday()),
            (23, 59, Weekday::Thu)
        );
        assert_eq!(
            (after.hour(), after.minute(), after.weekday()),
            (0, 0, Weekday::Fri)
        );
        assert_eq!((after.month(), after.day()), (3, 1));
        assert!(Face::new(None, &wifi).japan_time().is_none());
    }

    #[test]
    fn both_years_roll_over_at_jst_new_year() {
        let wifi = Wifi::default();
        let utc = DateTime::parse_from_rfc3339("2026-12-31T14:59:59Z").unwrap();
        let instant = UNIX_EPOCH + Duration::from_secs(utc.timestamp() as u64);
        let before = Face::new(Some(instant), &wifi).japan_time().unwrap();
        let after = Face::new(Some(instant + Duration::from_secs(1)), &wifi)
            .japan_time()
            .unwrap();
        assert_eq!(
            rauna_date(before.date_naive()),
            (2460, RaunaDay::YearEnd(5))
        );
        assert_eq!(
            rauna_date(after.date_naive()),
            (2461, RaunaDay::Month { month: 1, day: 1 })
        );
        assert_eq!((after.year(), after.hour(), after.minute()), (2027, 0, 0));
        assert_eq!(before.weekday().succ(), after.weekday());
    }

    #[test]
    fn calendar_matches_the_worker_fixtures() {
        #[derive(serde::Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Fixture {
            utc: String,
            world_seconds: i64,
            year: i32,
            weekday: u32,
            day: serde_json::Value,
        }

        let fixtures: Vec<Fixture> =
            serde_json::from_str(include_str!("../../../tests/fixtures/rauna-calendar.json"))
                .unwrap();
        assert!(!fixtures.is_empty());

        let epoch = NaiveDate::from_ymd_opt(JAPAN_ANCHOR_YEAR, 1, 1)
            .unwrap()
            .and_hms_opt(0, 0, 0)
            .unwrap();
        let wifi = Wifi::default();
        for fixture in fixtures {
            let utc = DateTime::parse_from_rfc3339(&fixture.utc).unwrap();
            let instant = UNIX_EPOCH + Duration::from_secs(utc.timestamp() as u64);
            let japan = Face::new(Some(instant), &wifi).japan_time().unwrap();
            let (year, day) = rauna_date(japan.date_naive());
            let day = match day {
                RaunaDay::Month { month, day } => {
                    serde_json::json!({ "kind": "month", "month": month, "day": day })
                }
                RaunaDay::YearEnd(day) => serde_json::json!({ "kind": "year-end", "day": day }),
                RaunaDay::ExtraDay => serde_json::json!({ "kind": "extra" }),
            };
            // The display drops seconds, but the simulation clock keeps them.
            let world_seconds =
                (japan.naive_local() - epoch).num_seconds() + i64::from(utc.second());
            assert_eq!(world_seconds, fixture.world_seconds, "{}", fixture.utc);
            assert_eq!(year, fixture.year, "{}", fixture.utc);
            assert_eq!(
                japan.weekday().number_from_monday(),
                fixture.weekday,
                "{}",
                fixture.utc
            );
            assert_eq!(day, fixture.day, "{}", fixture.utc);
        }
    }
}
