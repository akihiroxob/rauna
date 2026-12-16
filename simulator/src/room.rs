use std::time::{Duration, SystemTime, UNIX_EPOCH};

use minifb::{Key, KeyRepeat, Window};
use rauna_app::room::RoomState;
use rauna_renderer::room::Room;

use crate::rgb565_to_rgb888;

// Monday, 2026-12-14 JST. These timestamps are confined to the Mac preview.
const SCENARIOS: [(Key, u64, &str); 3] = [
    (Key::F1, 1_797_230_400, "15:40"),
    (Key::F2, 1_797_217_200, "12:00"),
    (Key::F3, 1_797_253_200, "22:00"),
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

    pub fn lid_closed(&self) -> bool {
        self.lid_closed
    }

    pub fn draw(
        &mut self,
        time: SystemTime,
        pixels: &mut [u32],
        dt_ms: f32,
    ) -> Result<(), &'static str> {
        self.room.draw(RoomState::at(time), dt_ms)?;
        for (output, &input) in pixels.iter_mut().zip(self.room.frame().as_chunks::<2>().0) {
            *output = rgb565_to_rgb888(u16::from_le_bytes(input));
        }
        Ok(())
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
        let time = |index: usize| UNIX_EPOCH + Duration::from_secs(SCENARIOS[index].1);

        preview.draw(time(1), &mut frame, 0.0).unwrap();
        let empty = frame.clone();
        preview.draw(time(0), &mut frame, 0.0).unwrap();
        assert_ne!(frame, empty);
        preview.draw(time(2), &mut frame, 0.0).unwrap();
        let asleep = frame.clone();
        preview.draw(time(2), &mut frame, 1000.0).unwrap();
        assert_ne!(frame, asleep);
        preview.draw(time(2), &mut frame, 2000.0).unwrap();
        assert_eq!(frame, asleep);
        preview.draw(time(1), &mut frame, 0.0).unwrap();
        assert_eq!(frame, empty);
    }
}
