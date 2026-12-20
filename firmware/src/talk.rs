use std::time::{Instant, SystemTime};

use rauna_app::audio::{MAX_SAMPLES, Recording, SAMPLE_RATE};
use rauna_app::talk::voice::Voice;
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
        voice: Option<&mut Voice>,
        free: bool,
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
        let mut voice = voice;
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
                    self.discard();
                    self.reply = None;
                    if let Some(voice) = &mut voice {
                        voice.cancel();
                    }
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
                Command::Check => {
                    if !voice.as_mut().is_some_and(|voice| voice.check(now)) {
                        self.answer(now);
                    }
                }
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
            self.deliver(recording, voice, now);
        }
        None
    }

    fn discard(&mut self) {
        self.mic = None;
        self.recorded = None;
        self.sending = false;
    }

    fn deliver(&mut self, recording: Recording, voice: Option<&mut Voice>, now: Instant) {
        let samples = recording.samples();
        // 内容は残さず、長さだけを記録する。
        println!(
            "Recording ready: {:.1} s{}",
            samples as f32 / SAMPLE_RATE as f32,
            if samples == MAX_SAMPLES {
                " (limit)"
            } else {
                ""
            },
        );
        if let Some(voice) = voice
            && voice.send(recording, SystemTime::now(), now)
        {
            return;
        }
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
