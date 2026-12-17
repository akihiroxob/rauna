use minifb::{MouseButton, MouseMode, Window};
use rauna_app::clock::Face;
use rauna_app::levels::Levels;
use rauna_app::talk::art::{MIC_COLUMNS, MIC_ROWS, mic_pixel};
use rauna_app::talk::overlay_pixel;
use rauna_app::ui::{Navigation, Point, PointerEvent, Release, Screen};
use rauna_app::wifi::WifiView;
use rauna_renderer::{HEIGHT, WIDTH};

use crate::rgb565_to_rgb888;

#[derive(Default)]
pub struct MouseInput {
    was_pressed: bool,
    start: Option<Point>,
    moved: bool,
    moved_far: bool,
}

impl MouseInput {
    pub fn update(&mut self, window: &Window, nav: &mut Navigation) -> Option<Release> {
        let pressed = window.get_mouse_down(MouseButton::Left);
        let previous = std::mem::replace(&mut self.was_pressed, pressed);
        let point = window.get_mouse_pos(MouseMode::Pass).map(|(x, y)| Point {
            x: x.floor() as i32,
            y: y.floor() as i32,
        });
        match (previous, pressed, point) {
            (false, true, Some(point)) => {
                self.start = Some(point);
                self.moved = false;
                self.moved_far = false;
                nav.handle(PointerEvent::Down(point));
            }
            (true, true, Some(point)) => {
                self.moved |= self.start.is_some_and(|start| !near(start, point));
                self.moved_far |= self.start.is_some_and(|start| !near_by(start, point, 24));
                nav.handle(PointerEvent::Move(point));
            }
            (true, false, Some(point)) => {
                nav.handle(PointerEvent::Up(point));
                return self.start.take().map(|start| Release {
                    start,
                    end: point,
                    tap: !self.moved && near(start, point),
                    near_tap: !self.moved_far && near_by(start, point, 24),
                });
            }
            (_, _, None) => {
                self.start = None;
                nav.handle(PointerEvent::Cancel);
            }
            (false, false, _) => {}
        }
        None
    }
}

fn near(a: Point, b: Point) -> bool {
    a.x.abs_diff(b.x).max(a.y.abs_diff(b.y)) <= 12
}

fn near_by(a: Point, b: Point, limit: u32) -> bool {
    let (dx, dy) = (a.x.abs_diff(b.x), a.y.abs_diff(b.y));
    dx <= limit && dy <= limit && dx * dx + dy * dy <= limit * limit
}

pub fn draw_preview(
    screen: Screen,
    levels: Levels,
    wifi: &WifiView,
    pixels: &mut [u32],
) -> Result<(), &'static str> {
    copy_preview(&rauna_app::preview::decode(screen, levels, wifi)?, pixels)
}

pub fn draw_clock(face: Face, pixels: &mut [u32]) -> Result<(), &'static str> {
    copy_preview(&rauna_app::preview::decode_clock(face)?, pixels)
}

pub fn draw_mic(pixels: &mut [u32], online: bool) {
    for y in MIC_ROWS {
        for x in MIC_COLUMNS {
            if let Some(color) = mic_pixel(x, y, online) {
                pixels[y * WIDTH + x] = rgb565_to_rgb888(color);
            }
        }
    }
}

pub fn draw_overlay(overlay: &[u8], pixels: &mut [u32]) {
    for (index, pixel) in pixels.iter_mut().enumerate() {
        if let Some(color) = overlay_pixel(overlay, index % WIDTH, index / WIDTH) {
            *pixel = rgb565_to_rgb888(color);
        }
    }
}

pub fn copy_preview(rgb565: &[u8], pixels: &mut [u32]) -> Result<(), &'static str> {
    if pixels.len() != WIDTH * HEIGHT || rgb565.len() != pixels.len() * 2 {
        return Err("Invalid window buffer dimensions");
    }
    for (pixel, &bytes) in pixels.iter_mut().zip(rgb565.as_chunks::<2>().0) {
        *pixel = rgb565_to_rgb888(u16::from_le_bytes(bytes));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use rauna_app::ui::Setting;
    use rauna_app::wifi::Wifi;

    #[test]
    fn all_previews_fill_the_circular_display() {
        let mut pixels = vec![0; WIDTH * HEIGHT];
        for screen in [
            Screen::Clock,
            Screen::Settings,
            Screen::Messages,
            Screen::Setting(Setting::Wifi),
            Screen::Setting(Setting::Brightness),
            Screen::Setting(Setting::Volume),
            Screen::Setting(Setting::DeviceInfo),
        ] {
            pixels.fill(u32::MAX);
            let wifi = Wifi::default();
            if screen == Screen::Clock {
                draw_clock(Face::new(None, &wifi), &mut pixels).unwrap();
            } else {
                draw_preview(screen, Levels::default(), &wifi.view(), &mut pixels).unwrap();
            }
            assert!(!pixels.contains(&u32::MAX));
            assert_ne!(pixels[HEIGHT / 2 * WIDTH + WIDTH / 2], 0);
            for (i, &pixel) in pixels.iter().enumerate() {
                if !crate::within_display(i % WIDTH, i / WIDTH) {
                    assert_eq!(pixel, 0);
                }
            }
        }
    }
}
