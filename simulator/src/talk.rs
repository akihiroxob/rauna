//! 会話画面の確認用。Mac のマイクは使わず、録音の長さと音量を模擬する。
//! 会話 API へは、`RAUNA_VOICE_WAV` で指定した音声を送る。

use std::time::{Instant, SystemTime};

use rauna_app::audio::{Recording, SAMPLE_RATE};
use rauna_app::talk::voice::Voice;
use rauna_app::talk::{Command, DemoReply, Failure, Update, View};
use rauna_app::ui::{Release, Screen};

pub struct Talk {
    pub view: View,
    pub overlay: Vec<u8>,
    recording: Option<Instant>,
    reply: Option<DemoReply>,
    demo: bool,
}

impl Talk {
    pub fn open(demo: bool, online: bool, now: Instant) -> Self {
        Self {
            view: View::open(online, now),
            overlay: Vec::new(),
            recording: None,
            reply: None,
            demo,
        }
    }

    /// 眠る前に話したことの返事から開く。
    pub fn resume(update: Update, now: Instant) -> Self {
        Self {
            view: View::resume(update, now),
            ..Self::open(false, false, now)
        }
    }

    /// ミルナから話しかける。
    pub fn speak(words: &[&str], now: Instant) -> Self {
        Self {
            view: View::speak(words, now),
            ..Self::open(false, false, now)
        }
    }

    /// 会話を離れるときに、次の画面を返す。`free` が偽の間は、新しい通信を始めない。
    pub fn update(
        &mut self,
        release: Option<Release>,
        online: bool,
        mut voice: Option<&mut Voice>,
        free: bool,
        now: Instant,
    ) -> Option<Screen> {
        if let Some(started) = self.recording {
            let seconds = now.duration_since(started).as_secs_f32();
            let level = (seconds * 9.0).sin().abs() * (seconds * 2.3).sin().abs() * 100.0;
            let samples = (seconds * SAMPLE_RATE as f32) as usize;
            self.view.capture(samples, level as u8);
        }
        if self.view.is_waiting()
            && let Some(update) = voice.as_mut().and_then(|voice| voice.poll(free, now))
        {
            self.view.update(update, now);
        }
        if let Some(update) = self.reply.as_mut().and_then(|reply| reply.poll(now)) {
            self.view.update(update, now);
        }
        if let Some(release) = release {
            self.view.release(release, online, now);
        }
        self.view.tick(now);
        while let Some(command) = self.view.take_command() {
            match command {
                Command::Record => {
                    self.recording = Some(now);
                    self.reply = None;
                    if let Some(voice) = &mut voice {
                        voice.cancel();
                    }
                }
                Command::Discard => self.recording = None,
                Command::Send | Command::Check => {
                    self.recording = None;
                    let accepted = voice.as_mut().is_some_and(|voice| {
                        if command == Command::Check {
                            return voice.check(now);
                        }
                        fixture().is_some_and(|audio| voice.send(audio, SystemTime::now(), now))
                    });
                    if accepted {
                        continue;
                    }
                    if self.demo {
                        self.reply = Some(DemoReply::new(now));
                    } else {
                        self.view.update(Update::Failed(Failure::Unavailable), now);
                    }
                }
                Command::Leave(screen) => return Some(screen),
            }
        }
        None
    }
}

/// 録音の代わりに送る、16 kHz・16 bit・モノラルの WAV。
fn fixture() -> Option<Recording> {
    let path = std::env::var_os("RAUNA_VOICE_WAV")?;
    let recording = std::fs::read(&path).ok().and_then(|wav| decode(&wav));
    if recording.is_none() {
        eprintln!("RAUNA_VOICE_WAV must be a 16 kHz mono 16-bit WAV file");
    }
    recording
}

fn decode(wav: &[u8]) -> Option<Recording> {
    let mut chunks = wav.strip_prefix(b"RIFF")?.get(4..)?.strip_prefix(b"WAVE")?;
    let mut supported = false;
    loop {
        let (id, rest) = chunks.split_at_checked(4)?;
        let (size, rest) = rest.split_at_checked(4)?;
        let size = u32::from_le_bytes(size.try_into().ok()?) as usize;
        let body = rest.get(..size)?;
        match id {
            b"fmt " => {
                // PCM、1チャンネル、16 kHz、16 bit。
                supported = body.get(..4)? == [1, 0, 1, 0]
                    && body.get(4..8)? == (SAMPLE_RATE as u32).to_le_bytes()
                    && body.get(14..16)? == [16, 0];
            }
            b"data" if supported => {
                let mut recording = Recording::new()?;
                let (samples, _) = body.as_chunks::<2>();
                let samples: Vec<_> = samples.iter().map(|&s| i16::from_le_bytes(s)).collect();
                recording.push(&samples);
                return Some(recording);
            }
            _ => {}
        }
        chunks = rest.get(size + size % 2..)?;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_only_the_recording_format_and_skips_other_chunks() {
        let mut recording = Recording::new().unwrap();
        recording.push(&[1, -2, 3]);
        let wav = recording.wav().to_vec();
        assert_eq!(decode(&wav).unwrap().wav(), wav);

        let mut padded = wav.clone();
        padded.splice(36..36, *b"FLLR\x03\0\0\0abc\0");
        assert_eq!(decode(&padded).unwrap().wav(), wav);

        let mut stereo = wav.clone();
        stereo[22] = 2;
        assert!(decode(&stereo).is_none());
        assert!(decode(&wav[..wav.len() - 1]).is_none());
    }
}
