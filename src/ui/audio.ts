"use client";

import { useCallback, useEffect, useRef, useState } from "react";

const SAMPLE_RATE = 16_000;
const LIMIT = 30;

// decodeAudioData resamples at the context rate. Downmix before quantizing to
// little-endian signed PCM so recordings from stereo devices don't clip.
export function monoWav(channels: Float32Array[]): Blob {
  const frames = Math.min(channels[0].length, LIMIT * SAMPLE_RATE);
  const buffer = new ArrayBuffer(44 + frames * 2);
  const view = new DataView(buffer);
  function tag(offset: number, text: string) {
    for (let i = 0; i < text.length; ++i) view.setUint8(offset + i, text.charCodeAt(i));
  }
  tag(0, "RIFF");
  view.setUint32(4, 36 + frames * 2, true);
  tag(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, SAMPLE_RATE, true);
  view.setUint32(28, SAMPLE_RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  tag(36, "data");
  view.setUint32(40, frames * 2, true);
  for (let frame = 0; frame < frames; ++frame) {
    let sum = 0;
    for (const channel of channels) sum += channel[frame];
    const value = Math.min(1, Math.max(-1, sum / channels.length));
    view.setInt16(44 + frame * 2, Math.round(value * (value < 0 ? 32768 : 32767)), true);
  }
  return new Blob([buffer], { type: "audio/wav" });
}

async function convert(blob: Blob) {
  const context = new OfflineAudioContext(1, 1, SAMPLE_RATE);
  const decoded = await context.decodeAudioData(await blob.arrayBuffer());
  if (!decoded.length) throw new Error("No audio");
  return monoWav(Array.from({ length: decoded.numberOfChannels }, (_, i) => decoded.getChannelData(i)));
}

type Playback = {
  pause: () => void;
  resume: () => void;
  stop: () => void;
};
type Capture = {
  stop: () => void;
  data: Promise<Blob | null>;
};

function record(stream: MediaStream, tick: (seconds: number) => void, failed: () => void): Capture {
  const mimeType = ["audio/webm;codecs=opus", "audio/mp4", "audio/webm", "audio/ogg;codecs=opus"].find(
    (type) => MediaRecorder.isTypeSupported(type),
  );
  const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
  const chunks: Blob[] = [];
  const started = performance.now();
  let timer: number;
  let stopped = false;
  function release() {
    window.clearInterval(timer);
    for (const track of stream.getTracks()) track.stop();
  }
  function stop() {
    if (stopped) return;
    stopped = true;
    if (recorder.state !== "inactive") recorder.stop();
    release();
  }
  const data = new Promise<Blob | null>((resolve) => {
    recorder.ondataavailable = (event) => {
      if (event.data.size) chunks.push(event.data);
    };
    function fail() {
      if (!stopped) failed();
      stop();
      resolve(null);
    }
    recorder.onerror = fail;
    recorder.onstop = () => {
      if (!stopped) return fail();
      resolve(chunks.length ? new Blob(chunks, { type: recorder.mimeType }) : null);
    };
  });
  recorder.start();
  timer = window.setInterval(() => {
    const seconds = Math.min(LIMIT, Math.floor((performance.now() - started) / 1000));
    tick(seconds);
    // Release the microphone but retain the final data until finishRecording().
    if (seconds >= LIMIT) stop();
  }, 125);
  return { stop, data };
}

type Speech = { text: string; voice: 0 | 1; demo: boolean };

export function useAudio(connected: boolean, notify: (message: string) => void) {
  const [state, setState] = useState<"idle" | "playing" | "paused">("idle");
  const [recording, setRecording] = useState(false);
  const [recordingSeconds, setSeconds] = useState(0);
  const element = useRef<HTMLAudioElement | null>(null);
  const active = useRef<Playback | null>(null);
  const capture = useRef<Capture | null>(null);
  const pending = useRef(false);
  const request = useRef(0);
  const warn = useRef(notify);
  const fallbackNotified = useRef(false);
  useEffect(() => {
    warn.current = notify;
  }, [notify]);

  const stop = useCallback(() => active.current?.stop(), []);
  useEffect(() => {
    window.addEventListener("saylo:pause", stop);
    return () => window.removeEventListener("saylo:pause", stop);
  }, [stop]);
  const pause = useCallback(() => active.current?.pause(), []);
  const resume = useCallback(() => active.current?.resume(), []);

  const play = useCallback(
    (source: Blob | Speech, speed: number): Promise<boolean> => {
      if (pending.current || capture.current) return Promise.resolve(false);
      stop();

      // Reuse one media element for subsequent turns on mobile Safari. The
      // first user gesture can authorize playback before the speech request.
      const player = (element.current ??= new Audio());
      const controller = new AbortController();
      let url: string | undefined;
      let utterance: SpeechSynthesisUtterance | undefined;
      let paused = false;
      let finished = false;
      setState("playing");
      return new Promise((resolve) => {
        function finish(success: boolean) {
          if (finished) return;
          finished = true;
          active.current = null;
          controller.abort();
          player.onended = player.onerror = null;
          player.pause();
          player.removeAttribute("src");
          if (url) URL.revokeObjectURL(url);
          if (utterance && !success) {
            window.speechSynthesis.cancel();
            if (paused) window.speechSynthesis.resume();
          }
          setState("idle");
          resolve(success);
        }
        function fail(message: string) {
          if (finished) return;
          warn.current(message);
          finish(false);
        }
        function startPlayer() {
          player.playbackRate = speed;
          player.play().catch(() => {
            if (!paused) fail("播放被中断，请点播放再试一次。");
          });
        }
        active.current = {
          stop: () => finish(false),
          pause() {
            if (paused) return;
            paused = true;
            if (utterance) window.speechSynthesis.pause();
            else player.pause();
            setState("paused");
          },
          resume() {
            if (!paused) return;
            paused = false;
            setState("playing");
            if (utterance) window.speechSynthesis.resume();
            else if (url) startPlayer();
          },
        };
        function load(clip: Blob) {
          if (finished) return;
          url = URL.createObjectURL(clip);
          player.onended = () => finish(true);
          player.onerror = () => fail("无法读取这段音频，请重试。");
          player.src = url;
          if (!paused) startPlayer();
        }
        if (source instanceof Blob) return load(source);

        function fallback(speech: Speech, reason: string) {
          if (finished) return;
          if (!window.speechSynthesis || !window.SpeechSynthesisUtterance) return fail(reason);
          if (!fallbackNotified.current) {
            fallbackNotified.current = true;
            warn.current(reason + " 已切换为设备朗读。");
          }
          const synth = window.speechSynthesis;
          utterance = new SpeechSynthesisUtterance(speech.text);
          const voices = synth.getVoices().filter((v) => v.lang.startsWith("en-US"));
          utterance.voice = voices[speech.voice] ?? voices[0] ?? null;
          utterance.lang = "en-US";
          utterance.rate = speed;
          utterance.onend = () => finish(true);
          utterance.onerror = () => fail("朗读不可用，请检查浏览器的音频权限。");
          synth.speak(utterance);
          if (paused) synth.pause();
        }
        if (!player.currentSrc) {
          const silence = URL.createObjectURL(monoWav([new Float32Array(160)]));
          player.src = silence;
          void player
            .play()
            .catch(() => {})
            .finally(() => URL.revokeObjectURL(silence));
        }
        void (async () => {
          try {
            const response = await fetch("/api/speech", {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                ...(source.demo ? { "x-saylo-demo": "1" } : {}),
              },
              body: JSON.stringify({ text: source.text, voice: source.voice }),
              signal: AbortSignal.any([controller.signal, AbortSignal.timeout(45_000)]),
            });
            if (!response.ok) {
              const { error, locked } = await response.json();
              if (locked) {
                window.dispatchEvent(new Event("saylo:locked"));
                return finish(false);
              }
              return fallback(source, error || "暂时无法生成语音。");
            }
            load(await response.blob());
          } catch {
            fallback(source, connected ? "语音服务暂时不可用。" : "本机朗读服务未连接。");
          }
        })();
      });
    },
    [connected, stop],
  );

  const speak = useCallback(
    (text: string, voice: 0 | 1, speed = 1, demo = false) => play({ text, voice, demo }, speed),
    [play],
  );
  const playClip = useCallback((blob: Blob) => play(blob, 1), [play]);

  const cancelRecording = useCallback(() => {
    request.current++;
    pending.current = false;
    capture.current?.stop();
    capture.current = null;
    setRecording(false);
    setSeconds(0);
  }, []);

  const startRecording = useCallback(async () => {
    if (pending.current || capture.current) return false;
    stop();
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder || !window.OfflineAudioContext) {
      warn.current("当前环境无法录音，请使用支持录音的浏览器和安全连接，或改用打字。");
      return false;
    }
    pending.current = true;
    const id = ++request.current;
    let stream: MediaStream | undefined;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1 } });
      if (request.current !== id) {
        stream.getTracks().forEach((track) => track.stop());
        return false;
      }
      setSeconds(0);
      capture.current = record(stream, setSeconds, () => {
        if (request.current !== id) return;
        cancelRecording();
        warn.current("录音中断，请重录或改用打字。");
      });
      setRecording(true);
      return true;
    } catch (error) {
      stream?.getTracks().forEach((track) => track.stop());
      if (request.current === id) {
        warn.current(
          error instanceof DOMException && error.name === "NotAllowedError"
            ? "请允许浏览器访问麦克风，或改用打字。"
            : "无法使用麦克风，请检查设备或改用打字。",
        );
      }
      return false;
    } finally {
      if (request.current === id) pending.current = false;
    }
  }, [cancelRecording, stop]);

  const finishRecording = useCallback(async () => {
    const session = capture.current;
    if (!session) return null;
    const id = request.current;
    capture.current = null;
    session.stop();
    setRecording(false);
    setSeconds(0);
    try {
      const clip = await session.data;
      if (clip?.size && request.current === id) {
        const wav = await convert(clip);
        return request.current === id ? wav : null;
      }
    } catch {
      /* A very short recording may have no decodable frames. */
    }
    if (request.current === id) warn.current("没有录到有效声音，请重新录制。");
    return null;
  }, []);

  useEffect(
    () => () => {
      stop();
      cancelRecording();
    },
    [stop, cancelRecording],
  );

  return {
    speak,
    playClip,
    pause,
    resume,
    stop,
    playing: state === "playing",
    paused: state === "paused",
    recording,
    recordingSeconds,
    startRecording,
    finishRecording,
    cancelRecording,
  };
}
