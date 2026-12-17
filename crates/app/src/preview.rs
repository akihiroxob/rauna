use miniz_oxide::inflate::decompress_to_vec_zlib_with_limit;

use crate::clock::Face;
use crate::levels::{Level, Levels, STEP};
use crate::ui::{DISPLAY_SIZE, Screen, Setting};
use crate::wifi::{Scan, Security, Setup, WifiView};
use crate::wifi_keyboard::PressedKey;

const ROW_BYTES: usize = DISPLAY_SIZE as usize * 2;
const FRAME_BYTES: usize = ROW_BYTES * DISPLAY_SIZE as usize;
const SLIDER_X: usize = 76;
const SLIDER_ROW_BYTES: usize = 314 * 2;
const CLOCK_BACKGROUND: &[u8] = include_bytes!("../../../assets/ui/clock.rgb565.zlib");
pub const SLIDER_ROWS: std::ops::Range<usize> = 120..312;

pub fn decode_clock(face: Face) -> Result<Vec<u8>, &'static str> {
    let mut frame = decode_background(CLOCK_BACKGROUND)?;
    face.draw(&mut frame);
    Ok(frame)
}

/// Decodes a screen into full-screen little-endian RGB565 pixels.
pub fn decode(screen: Screen, levels: Levels, wifi: &WifiView) -> Result<Vec<u8>, &'static str> {
    let source = match screen {
        Screen::Main => return Err("The main screen requires the 3D renderer"),
        Screen::Connecting | Screen::Talk => return Err("This screen draws its own view"),
        Screen::Clock => CLOCK_BACKGROUND,
        Screen::Settings => include_bytes!("../../../assets/ui/settings.rgb565.zlib").as_slice(),
        Screen::Messages => include_bytes!("../../../assets/ui/messages.rgb565.zlib").as_slice(),
        Screen::Setting(Setting::Wifi) if wifi.connected.is_some() => {
            include_bytes!("../../../assets/ui/wifi_connected.rgb565.zlib").as_slice()
        }
        Screen::Setting(Setting::Wifi) if wifi.connecting => {
            include_bytes!("../../../assets/ui/wifi_reconnecting.rgb565.zlib").as_slice()
        }
        Screen::Setting(Setting::Wifi) if wifi.enabled => {
            include_bytes!("../../../assets/ui/wifi_on.rgb565.zlib").as_slice()
        }
        Screen::Setting(Setting::Wifi) => {
            include_bytes!("../../../assets/ui/wifi_off.rgb565.zlib").as_slice()
        }
        Screen::WifiNetworks => match &wifi.scan {
            Scan::Searching(_) => {
                include_bytes!("../../../assets/ui/networks_searching.rgb565.zlib").as_slice()
            }
            Scan::Failed => {
                include_bytes!("../../../assets/ui/networks_failed.rgb565.zlib").as_slice()
            }
            Scan::Found(names) if !names.is_empty() => {
                include_bytes!("../../../assets/ui/networks.rgb565.zlib").as_slice()
            }
            _ => include_bytes!("../../../assets/ui/networks_empty.rgb565.zlib").as_slice(),
        },
        Screen::WifiSetup => match wifi.setup {
            Setup::Connecting => {
                include_bytes!("../../../assets/ui/wifi_connecting.rgb565.zlib").as_slice()
            }
            Setup::Failed => {
                include_bytes!("../../../assets/ui/wifi_connect_failed.rgb565.zlib").as_slice()
            }
            Setup::Password if wifi.can_connect => {
                include_bytes!("../../../assets/ui/wifi_password_ready.rgb565.zlib").as_slice()
            }
            Setup::Password => {
                include_bytes!("../../../assets/ui/wifi_password.rgb565.zlib").as_slice()
            }
        },
        Screen::Setting(Setting::Brightness) => {
            include_bytes!("../../../assets/ui/brightness.rgb565.zlib").as_slice()
        }
        Screen::Setting(Setting::Volume) => {
            include_bytes!("../../../assets/ui/volume.rgb565.zlib").as_slice()
        }
        Screen::Setting(Setting::DeviceInfo) => {
            include_bytes!("../../../assets/ui/device_info.rgb565.zlib").as_slice()
        }
    };

    let mut rgb565 = decode_background(source)?;
    if let Some(level) = screen.level() {
        update_level(&mut rgb565, level, levels)?;
    }
    match screen {
        Screen::WifiNetworks => {
            let (page, total, networks) = wifi.page();
            for (index, network) in networks.iter().enumerate() {
                let y = 128 + index * 48;
                draw_text(&mut rgb565, 101, y, &truncate(&network.name, 20));
                if wifi.connected.as_ref() == Some(network) {
                    draw_text(&mut rgb565, 352, y, "+");
                } else if wifi.saved.as_ref() == Some(network) {
                    draw_text(&mut rgb565, 352, y, "*");
                } else if network.security != Security::Open {
                    draw_lock(&mut rgb565, 352, y + 4);
                }
            }
            if total > 1 {
                draw_text(&mut rgb565, 215, 319, &format!("{}/{total}", page + 1));
            }
        }
        Screen::WifiSetup => {
            if let Some(network) = &wifi.selected {
                centered(&mut rgb565, 96, &truncate(&network.name, 22));
            }
            if wifi.setup == Setup::Password {
                let length = wifi.shown_password.len();
                let text = &wifi.shown_password[length.saturating_sub(15)..];
                draw_text(&mut rgb565, 101, 129, text);
                if length > 0 {
                    draw_text(&mut rgb565, 296, 129, &length.to_string());
                }
                let tab = 106 + wifi.mode.tab() * 67;
                rectangle(&mut rgb565, tab, 192, 53, 2);
                if !wifi.revealed {
                    for i in 0..17 {
                        rectangle(&mut rgb565, 341 + i, 131 + i, 2, 2);
                    }
                }
                for (index, characters) in wifi.mode.keys().into_iter().enumerate() {
                    let x = 96 + index % 3 * 94;
                    let y = 203 + index / 3 * 54;
                    if wifi.pressed_key == Some(PressedKey::Character(index)) {
                        key_outline(&mut rgb565, x + 3, y + 3, 80, 44);
                    }
                    if characters == " " {
                        draw_text(&mut rgb565, x + 13, y + 14, "Space");
                    } else {
                        let offsets = [(37, 14), (12, 14), (37, -2), (62, 14), (37, 30)];
                        for (character, (dx, dy)) in characters.chars().zip(offsets) {
                            draw_text(
                                &mut rgb565,
                                x + dx,
                                (y as i32 + dy) as usize,
                                character.encode_utf8(&mut [0; 4]),
                            );
                        }
                    }
                }
                if wifi.pressed_key == Some(PressedKey::Delete) {
                    key_outline(&mut rgb565, 378, 201, 60, 64);
                }
            }
        }
        Screen::Setting(Setting::Wifi) => {
            if let Some(network) = &wifi.connected {
                centered(&mut rgb565, 229, &truncate(&network.name, 22));
            }
        }
        _ => {}
    }
    Ok(rgb565)
}

pub(crate) fn decode_background(source: &[u8]) -> Result<Vec<u8>, &'static str> {
    let rgb565 = decompress_to_vec_zlib_with_limit(source, FRAME_BYTES)
        .map_err(|_| "Failed to decode UI preview")?;
    if rgb565.len() != FRAME_BYTES {
        return Err("Invalid UI preview dimensions");
    }
    Ok(rgb565)
}

fn draw_text(frame: &mut [u8], start_x: usize, start_y: usize, text: &str) {
    const GLYPHS: &[u8; 95 * 12 * 22] = include_bytes!("../../../assets/ui/ssid-glyphs.bin");
    for (column, character) in text.chars().enumerate() {
        let code = if (' '..='~').contains(&character) {
            character as usize
        } else {
            b'?' as usize
        };
        let glyph = (code - b' ' as usize) * 12 * 22;
        draw_mask::<12>(
            frame,
            start_x + column * 12,
            start_y,
            &GLYPHS[glyph..glyph + 12 * 22],
        );
    }
}

fn draw_mask<const WIDTH: usize>(frame: &mut [u8], x: usize, y: usize, mask: &[u8]) {
    draw_tinted_mask::<WIDTH>(frame, x, y, mask, (29 << 11) | (55 << 5) | 23);
}

pub(crate) fn draw_tinted_mask<const WIDTH: usize>(
    frame: &mut [u8],
    x: usize,
    y: usize,
    mask: &[u8],
    color: u16,
) {
    for (row, pixels) in mask.as_chunks::<WIDTH>().0.iter().enumerate() {
        for (column, &opacity) in pixels.iter().enumerate() {
            let opacity = u16::from(opacity);
            if opacity == 0 {
                continue;
            }
            let at = (y + row) * ROW_BYTES + (x + column) * 2;
            let bg = u16::from_le_bytes([frame[at], frame[at + 1]]);
            let blend = |back, ink| (back * (31 - opacity) + ink * opacity + 15) / 31;
            let r = blend(bg >> 11, color >> 11);
            let g = blend((bg >> 5) & 63, (color >> 5) & 63);
            let b = blend(bg & 31, color & 31);
            frame[at..at + 2].copy_from_slice(&((r << 11) | (g << 5) | b).to_le_bytes());
        }
    }
}

fn truncate(text: &str, max: usize) -> String {
    if text.chars().count() > max {
        let mut short: String = text.chars().take(max - 3).collect();
        short.push_str("...");
        short
    } else {
        text.into()
    }
}

fn centered(frame: &mut [u8], y: usize, text: &str) {
    draw_text(
        frame,
        (DISPLAY_SIZE as usize - text.chars().count() * 12) / 2,
        y,
        text,
    );
}

fn draw_lock(frame: &mut [u8], x: usize, y: usize) {
    rectangle(frame, x + 2, y, 7, 2);
    rectangle(frame, x + 2, y + 2, 2, 4);
    rectangle(frame, x + 7, y + 2, 2, 4);
    rectangle(frame, x, y + 6, 11, 8);
}

fn key_outline(frame: &mut [u8], x: usize, y: usize, w: usize, h: usize) {
    rectangle(frame, x + 4, y, w - 8, 3);
    rectangle(frame, x + 4, y + h - 3, w - 8, 3);
    rectangle(frame, x, y + 4, 3, h - 8);
    rectangle(frame, x + w - 3, y + 4, 3, h - 8);
}

fn rectangle(frame: &mut [u8], x: usize, y: usize, w: usize, h: usize) {
    let color = 0xeed7u16.to_le_bytes();
    for row in y..y + h {
        let start = row * ROW_BYTES + x * 2;
        for pixel in frame[start..start + w * 2].as_chunks_mut::<2>().0 {
            *pixel = color;
        }
    }
}

/// Updates only the icon, percentage and slider area in an existing frame.
pub fn update_level(frame: &mut [u8], level: Level, levels: Levels) -> Result<(), &'static str> {
    if frame.len() != FRAME_BYTES {
        return Err("Invalid UI preview dimensions");
    }
    let atlas = match level {
        Level::Brightness => include_bytes!("../../../assets/ui/brightness-levels.bin").as_slice(),
        Level::Volume => include_bytes!("../../../assets/ui/volume-levels.bin").as_slice(),
    };
    let index = usize::from((levels.get(level) - level.minimum()) / STEP);
    let count = usize::from((100 - level.minimum()) / STEP) + 1;
    let header_size = (count + 1) * 4;
    let header = atlas
        .get(..header_size)
        .ok_or("Invalid slider atlas header")?;
    let (offsets, _) = header.as_chunks::<4>();
    let start = u32::from_le_bytes(offsets[index]) as usize;
    let end = u32::from_le_bytes(offsets[index + 1]) as usize;
    let crop = atlas[header_size..]
        .get(start..end)
        .ok_or("Invalid slider atlas position")?;
    let size = SLIDER_ROW_BYTES * SLIDER_ROWS.len();
    let pixels = decompress_to_vec_zlib_with_limit(crop, size)
        .map_err(|_| "Failed to decode slider preview")?;
    if pixels.len() != size {
        return Err("Invalid slider preview dimensions");
    }
    for (y, row) in SLIDER_ROWS.zip(pixels.as_chunks::<SLIDER_ROW_BYTES>().0) {
        let x = y * ROW_BYTES + SLIDER_X * 2;
        frame[x..x + SLIDER_ROW_BYTES].copy_from_slice(row);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::wifi::{Network, Wifi};

    #[test]
    fn wifi_results_render_names_and_track_the_current_page() {
        let mut wifi = Wifi::default();
        wifi.begin_scan();
        let request = wifi.request().unwrap();
        let busy = decode(Screen::WifiNetworks, Levels::default(), &wifi.view()).unwrap();
        assert!(
            wifi.complete(
                request,
                Ok(["ABC", "DEF", "GHI", "JKL", "MNO"]
                    .map(|name| Network {
                        name: name.into(),
                        security: Security::Wpa2
                    })
                    .to_vec())
            )
        );
        let first = decode(Screen::WifiNetworks, Levels::default(), &wifi.view()).unwrap();
        assert_ne!(busy, first);
        wifi.scroll(true);
        let second = decode(Screen::WifiNetworks, Levels::default(), &wifi.view()).unwrap();
        assert_ne!(first, second);
        assert_ne!(
            second,
            decode(
                Screen::WifiNetworks,
                Levels::default(),
                &Wifi::default().view()
            )
            .unwrap()
        );
    }

    #[test]
    fn every_slider_level_changes_the_rendered_frame() {
        for (setting, level) in [
            (Setting::Brightness, Level::Brightness),
            (Setting::Volume, Level::Volume),
        ] {
            let mut frame = decode(
                Screen::Setting(setting),
                Levels::default(),
                &Wifi::default().view(),
            )
            .unwrap();
            let mut previous = None;
            for value in (level.minimum()..=100).step_by(usize::from(STEP)) {
                let levels = Levels::from_bytes([value, value]);
                update_level(&mut frame, level, levels).unwrap();
                assert_ne!(previous.as_ref(), Some(&frame));
                previous = Some(frame.clone());
            }
        }
    }
}
