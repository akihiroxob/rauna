//! 会話画面の確認用。Mac のマイクは使わず、録音の長さと音量を模擬する。

use std::time::Instant;

use rauna_app::audio::SAMPLE_RATE;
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

    /// 会話を離れるときに、次の画面を返す。
    pub fn update(
        &mut self,
        release: Option<Release>,
        online: bool,
        now: Instant,
    ) -> Option<Screen> {
        if let Some(started) = self.recording {
            let seconds = now.duration_since(started).as_secs_f32();
            let level = (seconds * 9.0).sin().abs() * (seconds * 2.3).sin().abs() * 100.0;
            let samples = (seconds * SAMPLE_RATE as f32) as usize;
            self.view.capture(samples, level as u8);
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
                }
                Command::Discard => self.recording = None,
                Command::Send | Command::Check => {
                    self.recording = None;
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
