pub const SLIDER_START: i32 = 96;
pub const SLIDER_END: i32 = 370;
pub const STEP: u8 = 5;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Level {
    Brightness,
    Volume,
}

impl Level {
    pub const fn minimum(self) -> u8 {
        match self {
            Self::Brightness => 10,
            Self::Volume => 0,
        }
    }

    pub fn at_slider_x(self, x: i32) -> u8 {
        let range = i32::from((100 - self.minimum()) / STEP);
        let width = SLIDER_END - SLIDER_START;
        let offset = x.clamp(SLIDER_START, SLIDER_END) - SLIDER_START;
        let steps = (offset * range + width / 2) / width;
        self.minimum() + steps as u8 * STEP
    }

    fn normalize(self, value: u8) -> u8 {
        let value = value.clamp(self.minimum(), 100);
        (value + STEP / 2) / STEP * STEP
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Levels {
    brightness: u8,
    volume: u8,
}

impl Default for Levels {
    fn default() -> Self {
        Self::from_bytes([70, 50])
    }
}

impl Levels {
    pub fn from_bytes([brightness, volume]: [u8; 2]) -> Self {
        Self {
            brightness: Level::Brightness.normalize(brightness),
            volume: Level::Volume.normalize(volume),
        }
    }

    pub fn to_bytes(self) -> [u8; 2] {
        [self.brightness, self.volume]
    }

    pub fn get(self, level: Level) -> u8 {
        match level {
            Level::Brightness => self.brightness,
            Level::Volume => self.volume,
        }
    }

    pub(crate) fn set_from_x(&mut self, level: Level, x: i32) {
        let value = level.at_slider_x(x);
        match level {
            Level::Brightness => self.brightness = value,
            Level::Volume => self.volume = value,
        }
    }
}
