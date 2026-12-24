use std::collections::VecDeque;

use super::*;

const TIME: SystemTime = UNIX_EPOCH;

/// 決めた順に応答し、呼ばれた内容を残す。
#[derive(Default)]
struct Script {
    responses: Mutex<VecDeque<Option<(u16, &'static str)>>>,
    calls: Mutex<Vec<(String, bool)>>,
    nicknames: Mutex<Vec<bool>>,
    seed: Mutex<u8>,
}

impl Transport for Script {
    fn call(&self, call: Call) -> Option<Response> {
        let mut calls = self.calls.lock().unwrap();
        calls.push((call.request, call.audio.is_some()));
        if let Some(audio) = call.audio {
            self.nicknames.lock().unwrap().push(audio.nickname);
            assert_eq!(audio.recording.lock().unwrap().wav().len(), 44 + 3200);
            audio.uploaded.store(true, Ordering::Release);
        }
        let (status, body) = self.responses.lock().unwrap().pop_front().unwrap()?;
        Some(Response {
            status,
            body: body.into(),
        })
    }

    fn random(&self) -> Option<[u8; 16]> {
        let mut seed = self.seed.lock().unwrap();
        *seed += 1;
        Some([*seed; 16])
    }
}

struct Line {
    voice: Voice,
    script: Arc<Script>,
    now: Instant,
}

impl Line {
    fn new(responses: &[Option<(u16, &'static str)>]) -> Self {
        let script = Arc::new(Script::default());
        *script.responses.lock().unwrap() = responses.iter().copied().collect();
        Self {
            voice: Voice::new(script.clone()),
            script,
            now: Instant::now(),
        }
    }

    fn send(&mut self) {
        let mut recording = Recording::new().unwrap();
        recording.push(&[1; 1600]);
        assert!(self.voice.send(recording, TIME, self.now));
    }

    /// 次の通信を終えて、その結果を返す。音声を送り終えた知らせは飛ばす。
    fn step(&mut self) -> Option<Update> {
        self.now += LAST_DELAY;
        assert_eq!(self.voice.poll(true, self.now), None);
        assert!(self.voice.is_busy());
        while !self.voice.running.as_ref().unwrap().worker.is_finished() {
            thread::yield_now();
        }
        self.voice.poll(true, self.now)
    }

    fn uploads(&self) -> Vec<bool> {
        let calls = self.script.calls.lock().unwrap();
        assert!(calls.iter().all(|(request, _)| *request == calls[0].0));
        calls.iter().map(|&(_, upload)| upload).collect()
    }
}

const HEARD: &str = r#"{"status":"pending","transcript":"こんにちは","retryable":false}"#;
const THINKING: &str = r#"{"status":"processing","transcript":"こんにちは","retryable":false}"#;
const DONE: &str = r#"{"status":"completed","transcript":"こんにちは","reply":{"text":"やっほー！","usedFactIds":[]}}"#;
const REUPLOAD: &str = r#"{"status":"failed","retryable":true,"errorCode":"REUPLOAD_REQUIRED"}"#;

#[test]
fn a_recording_is_sent_once_and_its_transcript_and_reply_arrive_in_order() {
    let mut line = Line::new(&[Some((202, HEARD)), Some((200, THINKING)), Some((200, DONE))]);
    line.send();
    assert!(line.voice.pending().is_some());
    assert_eq!(line.step(), Some(Update::Heard("こんにちは".into())));
    assert!(!line.voice.is_uploading(line.now));
    assert_eq!(line.step(), None);
    assert_eq!(line.step(), Some(Update::Reply("やっほー！".into())));
    assert_eq!(line.voice.pending(), None);
    assert_eq!(line.uploads(), [true, false, false]);
}

#[test]
fn a_lost_response_is_checked_before_the_same_recording_is_sent_again() {
    let mut line = Line::new(&[
        None,
        Some((404, r#"{"code":"NOT_FOUND"}"#)),
        Some((202, HEARD)),
    ]);
    line.send();
    assert_eq!(line.step(), None);
    assert_eq!(line.step(), None);
    assert_eq!(line.step(), Some(Update::Heard("こんにちは".into())));
    assert_eq!(line.uploads(), [true, false, true]);

    // サーバーに届いていれば、送り直さない。
    let mut line = Line::new(&[None, Some((200, HEARD))]);
    line.send();
    assert_eq!(line.step(), None);
    assert_eq!(line.step(), Some(Update::Heard("こんにちは".into())));
    assert_eq!(line.uploads(), [true, false]);

    let mut line = Line::new(&[Some((503, REUPLOAD)), Some((202, HEARD))]);
    line.send();
    assert_eq!(line.step(), None);
    assert_eq!(line.step(), Some(Update::Heard("こんにちは".into())));
    assert_eq!(line.uploads(), [true, true]);
}

#[test]
fn failures_end_the_request_with_a_reason() {
    for (responses, failure) in [
        (vec![None, None, None], Failure::Network),
        (vec![Some((500, "oops")); 3], Failure::Network),
        (
            vec![Some((503, r#"{"code":"VOICE_UNAVAILABLE"}"#)); 3],
            Failure::Network,
        ),
        (vec![Some((401, "{}"))], Failure::Unavailable),
        (
            vec![Some((400, r#"{"code":"INVALID_AUDIO"}"#))],
            Failure::Unavailable,
        ),
        (
            vec![Some((
                400,
                r#"{"status":"failed","errorCode":"NO_SPEECH"}"#,
            ))],
            Failure::NoSpeech,
        ),
        (
            vec![Some((409, r#"{"code":"REQUEST_EXPIRED"}"#))],
            Failure::Network,
        ),
        (
            vec![Some((
                200,
                r#"{"status":"failed","retryable":false,"errorCode":"TEMPORARY_FAILURE"}"#,
            ))],
            Failure::Network,
        ),
    ] {
        let mut line = Line::new(&responses);
        line.send();
        for _ in 1..responses.len() {
            assert_eq!(line.step(), None);
        }
        assert_eq!(line.step(), Some(Update::Failed(failure)));
        assert_eq!(line.voice.pending(), None);
    }
}

#[test]
fn a_heard_request_can_be_checked_again_after_the_connection_fails() {
    let mut line = Line::new(&[
        Some((202, HEARD)),
        None,
        None,
        None,
        Some((200, THINKING)),
        Some((200, DONE)),
    ]);
    line.send();
    assert!(matches!(line.step(), Some(Update::Heard(_))));
    assert_eq!(line.step(), None);
    assert_eq!(line.step(), None);
    assert_eq!(line.step(), Some(Update::Failed(Failure::Timeout)));
    assert!(line.voice.check(line.now));
    assert!(matches!(line.step(), Some(Update::Heard(_))));
    assert!(matches!(line.step(), Some(Update::Reply(_))));
    assert_eq!(line.uploads(), [true, false, false, false, false, false]);
}

#[test]
fn a_recent_request_resumes_after_waking_without_its_recording() {
    let request = request_id(TIME, [9; 16]);
    let mut line = Line::new(&[Some((200, DONE))]);
    let later = TIME + RESUME_LIMIT - Duration::from_secs(1);
    assert!(line.voice.resume(request.clone(), later, line.now));
    assert_eq!(line.step(), Some(Update::Reply("やっほー！".into())));
    assert_eq!(line.uploads(), [false]);
    assert!(
        !line
            .voice
            .resume(request.clone(), TIME + RESUME_LIMIT, line.now)
    );
    assert!(!line.voice.resume("broken".into(), TIME, line.now));

    // 音声が届く前に眠っていたら、待たずに終える。
    for body in [(404, r#"{"code":"NOT_FOUND"}"#), (200, REUPLOAD)] {
        let mut line = Line::new(&[Some(body)]);
        assert!(line.voice.resume(request.clone(), TIME, line.now));
        assert_eq!(line.step(), Some(Update::Failed(Failure::Network)));
        assert_eq!(line.voice.pending(), None);
    }
}

#[test]
fn leaving_ignores_the_result_and_nothing_starts_while_the_line_is_taken() {
    let mut line = Line::new(&[Some((200, DONE))]);
    line.send();
    assert_eq!(line.voice.poll(false, line.now), None);
    assert!(!line.voice.is_busy());
    // 順番を待つ間も、音声はまだ届いていない。
    assert!(line.voice.is_uploading(line.now));
    assert!(!line.voice.is_uploading(line.now + UPLOAD_LIMIT));
    assert_eq!(line.voice.poll(true, line.now), None);
    line.voice.cancel();
    assert!(!line.voice.is_uploading(line.now));
    while line.voice.is_busy() {
        assert_eq!(line.voice.poll(true, line.now), None);
        thread::yield_now();
    }
    assert_eq!(line.voice.pending(), None);
}

#[test]
fn request_ids_carry_the_time_and_the_uuid_version() {
    let time = UNIX_EPOCH + Duration::from_millis(0x0198_7654_3210);
    let id = request_id(time, [0xff; 16]);
    assert_eq!(id, "01987654-3210-7fff-bfff-ffffffffffff");
    assert_eq!(sent_at(&id), Some(time));
    assert_eq!(
        api::send_key([0xff; 16]),
        "ffffffff-ffff-4fff-bfff-ffffffffffff"
    );
}

#[test]
fn the_answer_to_the_nickname_question_is_marked_until_milna_replies() {
    let mut line = Line::new(&[Some((202, HEARD)), Some((200, DONE)), Some((200, DONE))]);
    line.voice.ask_nickname();
    line.send();
    assert_eq!(line.step(), Some(Update::Heard("こんにちは".into())));
    assert!(!line.voice.take_named());
    assert_eq!(line.step(), Some(Update::Reply("やっほー！".into())));
    assert!(line.voice.take_named());
    assert!(!line.voice.take_named());
    // 次の発言には印を付けない。
    line.send();
    line.step();
    assert_eq!(*line.script.nicknames.lock().unwrap(), [true, false]);
}
