use std::time::{Duration, SystemTime, UNIX_EPOCH};

use minifb::{Key, KeyRepeat, Window};
use rauna_app::room::{Acting, RoomState};
use rauna_renderer::room::Room;

use crate::ui::copy_preview;

// Monday, 2026-12-14 JST. These timestamps are confined to the Mac preview.
const SCENARIOS: [(Key, u64, &str); 9] = [
    (Key::F1, 1_797_230_400, "15:40"),
    (Key::F2, 1_797_217_200, "12:00"),
    (Key::F3, 1_797_253_200, "22:00"),
    (Key::F5, 1_797_201_900, "07:45"),
    (Key::F6, 1_797_248_400, "20:40"),
    // 夏の制服を着る、2026年7月6日（月）。
    (Key::F7, 1_783_291_500, "07:45"),
    // 休日の私服。12月19日（土）、7月4日（土）、7月5日（日）。
    (Key::F8, 1_797_639_000, "09:10"),
    (Key::F9, 1_783_123_800, "09:10"),
    (Key::F10, 1_783_233_600, "15:40"),
];

pub struct Preview {
    room: Room,
    fixed_time: Option<SystemTime>,
    lid_closed: bool,
}

impl Preview {
    pub fn new() -> Result<Self, &'static str> {
        Ok(Self {
            room: Room::new()?,
            fixed_time: None,
            lid_closed: false,
        })
    }

    pub fn start_present(&mut self, window: &mut Window) {
        let (_, timestamp, time) = SCENARIOS[0];
        self.fixed_time = Some(UNIX_EPOCH + Duration::from_secs(timestamp));
        window.set_title(&format!("Rauna Simulator · {time} JST"));
    }

    pub fn update(&mut self, window: &mut Window) -> SystemTime {
        for (key, timestamp, time) in SCENARIOS {
            if window.is_key_pressed(key, KeyRepeat::No) {
                self.fixed_time = Some(UNIX_EPOCH + Duration::from_secs(timestamp));
                window.set_title(&format!("Rauna Simulator · {time} JST"));
            }
        }
        if window.is_key_pressed(Key::F4, KeyRepeat::No) {
            self.fixed_time = None;
            window.set_title("Rauna Simulator");
        }
        if window.is_key_pressed(Key::L, KeyRepeat::No) {
            self.lid_closed = !self.lid_closed;
        }
        self.fixed_time.unwrap_or_else(SystemTime::now)
    }

    /// 眠りから覚めると、ミルナは一人で過ごしている。
    pub fn wake(&mut self) -> Result<(), &'static str> {
        self.room = Room::new()?;
        Ok(())
    }

    pub fn lid_closed(&self) -> bool {
        self.lid_closed
    }

    pub fn notice(&mut self) {
        self.room.notice();
    }

    pub fn is_here(&self) -> bool {
        self.room.is_here()
    }

    pub fn call(&mut self) {
        self.room.call();
    }

    pub fn draw(
        &mut self,
        state: RoomState,
        acting: Acting,
        pixels: &mut [u32],
        dt_ms: f32,
    ) -> Result<(), &'static str> {
        self.room.draw(state, acting, dt_ms)?;
        copy_preview(self.room.frame(), pixels)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use rauna_renderer::{HEIGHT, WIDTH};

    #[test]
    fn room_clears_the_model_when_milna_leaves() {
        let mut preview = Preview::new().unwrap();
        let mut frame = vec![0; WIDTH * HEIGHT];
        let time =
            |index: usize| RoomState::at(UNIX_EPOCH + Duration::from_secs(SCENARIOS[index].1));

        preview
            .draw(time(1), Acting::Resting, &mut frame, 0.0)
            .unwrap();
        let empty = frame.clone();
        preview
            .draw(time(0), Acting::Resting, &mut frame, 0.0)
            .unwrap();
        assert_ne!(frame, empty);
        preview
            .draw(time(2), Acting::Resting, &mut frame, 0.0)
            .unwrap();
        let asleep = frame.clone();
        preview
            .draw(time(2), Acting::Resting, &mut frame, 1000.0)
            .unwrap();
        assert_ne!(frame, asleep);
        preview
            .draw(time(2), Acting::Resting, &mut frame, 2000.0)
            .unwrap();
        assert_eq!(frame, asleep);
        preview
            .draw(time(1), Acting::Resting, &mut frame, 0.0)
            .unwrap();
        assert_eq!(frame, empty);
    }
}
