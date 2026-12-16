use esp_idf_svc::sys::EspError;
use rauna_app::ui::DISPLAY_SIZE;
use rauna_renderer::{HEIGHT, TILE_ROWS, WIDTH};
use std::ops::Range;

unsafe extern "C" {
    fn board_display_init();
    fn board_display_set_brightness(percent: u8) -> i32;
    fn board_display_draw_rows(y: i32, rows: i32, pixels: *const u16);
}

pub struct Display;

impl Display {
    pub fn new() -> Self {
        unsafe { board_display_init() };
        Self
    }

    pub fn set_brightness(&mut self, percent: u8) -> Result<(), EspError> {
        EspError::convert(unsafe { board_display_set_brightness(percent) })
    }

    pub fn draw_preview_rows(&mut self, data: &[u8], rows: Range<usize>) {
        self.draw_room_rows(data, rows, false);
    }

    pub fn draw_room_rows(&mut self, data: &[u8], rows: Range<usize>, unread: bool) {
        let mut tile = vec![0; WIDTH * TILE_ROWS];
        let region = &data[rows.start * WIDTH * 2..rows.end * WIDTH * 2];
        let region_start = rows.start;
        for (index, bytes) in region.chunks(WIDTH * TILE_ROWS * 2).enumerate() {
            let rows = bytes.len() / (WIDTH * 2);
            let pixels = &mut tile[..WIDTH * rows];
            for (pixel, &raw) in pixels.iter_mut().zip(bytes.as_chunks::<2>().0) {
                *pixel = u16::from_le_bytes(raw);
            }
            let top = region_start + index * TILE_ROWS;
            if unread {
                for y in top..top + rows {
                    if rauna_app::inbox::bitmap::ENVELOPE_ROWS.contains(&y) {
                        for x in rauna_app::inbox::bitmap::ENVELOPE_COLUMNS {
                            if let Some(color) = rauna_app::inbox::bitmap::envelope_pixel(x, y) {
                                pixels[(y - top) * WIDTH + x] = color;
                            }
                        }
                    }
                }
            }
            self.draw_rows(top, rows, pixels);
        }
    }

    pub fn draw_changed_rows(&mut self, previous: &[u8], next: &[u8]) {
        // The panel's even-aligned windows allow updating rows in pairs.
        const PAIR_BYTES: usize = WIDTH * 4;
        let mut start = None;
        for (pair, (old, new)) in previous
            .as_chunks::<PAIR_BYTES>()
            .0
            .iter()
            .zip(next.as_chunks::<PAIR_BYTES>().0)
            .enumerate()
        {
            if old != new {
                start.get_or_insert(pair * 2);
            } else if let Some(first) = start.take() {
                self.draw_preview_rows(next, first..pair * 2);
            }
        }
        if let Some(first) = start {
            self.draw_preview_rows(next, first..HEIGHT);
        }
    }

    pub fn draw_rows(&mut self, y: usize, rows: usize, pixels: &[u16]) {
        assert!(rows > 0 && rows <= TILE_ROWS);
        assert!(y <= HEIGHT - rows);
        assert_eq!(pixels.len(), WIDTH * rows);
        unsafe { board_display_draw_rows(y as i32, rows as i32, pixels.as_ptr()) };
    }
}

const _: () = assert!(WIDTH == DISPLAY_SIZE as usize && HEIGHT == DISPLAY_SIZE as usize);
