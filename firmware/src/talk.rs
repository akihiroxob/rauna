use std::time::Instant;

use rauna_app::audio::{MAX_SAMPLES, Recording, SAMPLE_RATE};
use rauna_app::talk::{Command, DemoReply, Failure, Update, View};
use rauna_app::ui::{Release, Screen};

use crate::mic::Mic;

/// 会話画面の操作を、マイクと送信につなぐ。画面を離れると録音も消える。
pub struct Talk {
    pub view: View,
    pub overlay: Vec<u8>,
    mic: Option<Mic>,
    recorded: Option<Recording>,
    sending: bool,
    reply: Option<DemoReply>,
    demo: bool,
}

impl Talk {
    pub fn open(demo: bool, online: bool, now: Instant) -> Self {
        Self {
            view: View::open(online, now),
            overlay: Vec::new(),
            mic: None,
            recorded: None,
            sending: false,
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
        if let Some(mic) = &mut self.mic {
            self.view.capture(mic.samples(), mic.level());
            if let Some(result) = mic.poll() {
                self.mic = None;
                match result {
                    Ok(recording) => {
                        self.view.capture(recording.samples(), 0);
                        self.recorded = Some(recording);
                    }
                    Err(error) => {
                        println!("Microphone failed: {error}");
                        self.sending = false;
                        self.view.update(Update::Failed(Failure::Microphone), now);
                    }
                }
            }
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
                    self.discard();
                    self.reply = None;
                    match Mic::start() {
                        Ok(mic) => self.mic = Some(mic),
                        Err(error) => {
                            println!("Microphone task could not start: {error}");
                            self.view.update(Update::Failed(Failure::Microphone), now);
                        }
                    }
                }
                Command::Discard => self.discard(),
                Command::Send => {
                    if let Some(mic) = &self.mic {
                        mic.stop();
                    }
                    self.sending = true;
                }
                Command::Check => self.answer(now),
                Command::Leave(screen) => {
                    self.discard();
                    return Some(screen);
                }
            }
        }
        if self.sending
            && let Some(recording) = self.recorded.take()
        {
            self.sending = false;
            self.deliver(recording, now);
        }
        None
    }

    fn discard(&mut self) {
        self.mic = None;
        self.recorded = None;
        self.sending = false;
    }

    /// 会話 API の接続先と認証が決まったら、ここから WAV を送る。
    fn deliver(&mut self, mut recording: Recording, now: Instant) {
        let samples = recording.samples();
        // 内容は残さず、長さだけを記録する。
        println!(
            "Recording ready: {:.1} s, {} bytes{}",
            samples as f32 / SAMPLE_RATE as f32,
            recording.wav().len(),
            if samples == MAX_SAMPLES {
                " (limit)"
            } else {
                ""
            },
        );
        self.answer(now);
    }

    fn answer(&mut self, now: Instant) {
        if self.demo {
            self.reply = Some(DemoReply::new(now));
        } else {
            self.view.update(Update::Failed(Failure::Unavailable), now);
        }
    }
}
