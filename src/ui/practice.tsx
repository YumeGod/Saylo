import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { motion } from "motion/react";
import {
  ArrowLeft,
  ArrowRight,
  Captions,
  Check,
  ChevronDown,
  ChevronLeft,
  CircleCheck,
  Headphones,
  Languages,
  Lightbulb,
  Mic,
  Pause,
  Play,
  Repeat1,
  RotateCcw,
  Send,
  SkipBack,
  SkipForward,
  Square,
  Volume2,
  X,
} from "lucide-react";
import {
  initial,
  isComplete,
  norm,
  steps,
  type DrillCheck,
  type Feedback,
  type Lesson,
  type Library,
  type Line,
  type Message,
  type Reply,
  type ReviewResult,
  type Run,
  type StudyInput,
} from "@/lib/model";
import { api, errorText, Spinner, Wave, type Notify } from "./common";
import { useAudio } from "./audio";
import { StudyBookmark, Words } from "./words";
import "./practice.css";

type Props = {
  lesson: Lesson;
  starting: Run;
  lib: Library;
  notify: Notify;
  save: (item: StudyInput) => void;
  persist: (id: string, run: Run, goalCount: number, reset?: boolean) => void;
  collect: (item: StudyInput) => void;
  offline: boolean;
  leave: () => void;
  next: () => void;
};
type Sound = ReturnType<typeof useAudio>;
type UpdateMode = "save" | "initialize" | "reset";
type Phrase = Line & Partial<Pick<StudyInput, "context" | "speaker" | "cue">>;
type Context = Props & {
  run: Run;
  update: (patch: Partial<Run>, mode?: UpdateMode) => void;
  go: (stage: number) => void;
  audio: Sound;
  translated: boolean;
  favorite: (line: Phrase) => React.ReactNode;
};

function beforeLine(lesson: Lesson, i: number) {
  const previous = lesson.lines[i - 1];
  return previous ? { context: previous.en, speaker: i % 2 ? lesson.partner : lesson.learner } : {};
}

function beforeMessage(lesson: Lesson, messages: Message[], i: number) {
  const previous = messages[i - 1];
  return previous
    ? { context: previous.en, speaker: previous.role === "assistant" ? lesson.partner : lesson.learner }
    : {};
}

// Suggestions may quote just a fragment of the learner's response.
function beforeSuggestion(lesson: Lesson, messages: Message[], original: string) {
  const quote = norm(original);
  if (!quote) return {};
  let index = messages.findLastIndex((m) => m.role === "user" && norm(m.en) === quote);
  if (index < 0) index = messages.findLastIndex((m) => m.role === "user" && norm(m.en).includes(quote));
  return beforeMessage(lesson, messages, index);
}

// Only attach an exchange when the exercise frame identifies a unique learner turn.
function beforeDrill(lesson: Lesson, pattern: string) {
  const [start, end] = pattern.toLowerCase().split("___");
  const matches = lesson.lines.flatMap(({ en }, i) =>
    i % 2 && en.toLowerCase().startsWith(start) && en.toLowerCase().endsWith(end) ? [i] : [],
  );
  return matches.length === 1 ? beforeLine(lesson, matches[0]) : {};
}
type Job = (fn: () => Promise<void>) => Promise<void>;
function useJob(notify: Notify) {
  const [busy, setBusy] = useState(false);
  const active = useRef(false);
  const perform: Job = async (fn) => {
    if (active.current) return;
    active.current = true;
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      notify(errorText(e));
    } finally {
      active.current = false;
      setBusy(false);
    }
  };
  return { busy, perform };
}

export function Practice(props: Props) {
  const { lesson, starting, lib, save, leave, notify, offline, persist } = props;
  const audio = useAudio(lib.connected, notify);
  const [run, setRun] = useState(starting);
  const [translated, translate] = useState(false);
  const [subtitles, showSubs] = useState(true);
  const latest = useRef(starting);
  const alive = useRef(true);
  const step = run.stage;
  const locked = isComplete(run, lesson.goals.length);
  const pastSteps = locked ? 4 : Math.min(step, 3);
  const host = useRef<HTMLElement>(null);
  // Mobile Safari changes the visible viewport independently of the layout on keyboard open.
  useEffect(() => {
    const viewport = window.visualViewport;
    const el = host.current;
    if (!viewport || !el || !(step === 2 || step === 3)) return;
    const fit = () => {
      if (viewport.scale !== 1) return;
      const keyboard = window.innerHeight - viewport.height > 100;
      el.classList.toggle("typing", keyboard);
      el.style.height = keyboard ? viewport.height + "px" : "";
      el.style.top = keyboard ? viewport.offsetTop + "px" : "";
    };
    fit();
    viewport.addEventListener("resize", fit);
    viewport.addEventListener("scroll", fit);
    return () => {
      viewport.removeEventListener("resize", fit);
      viewport.removeEventListener("scroll", fit);
      el.classList.remove("typing");
      el.style.height = "";
      el.style.top = "";
    };
  }, [step]);
  // Save actions, never renders. Reopening a lesson or reading a past review
  // must not create a new study day or move the lesson up in history.
  const update = useCallback(
    (patch: Partial<Run>, mode: UpdateMode = "save") => {
      if (!alive.current) return;
      const next = { ...latest.current, ...patch };
      latest.current = next;
      setRun(next);
      if (mode !== "initialize" && !offline)
        persist(lesson.id, next, lesson.goals.length, mode === "reset");
    },
    [persist, lesson.id, lesson.goals.length, offline],
  );
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(() => {
    window.addEventListener("saylo:lookup", audio.stop);
    return () => window.removeEventListener("saylo:lookup", audio.stop);
  }, [audio.stop]);
  const wasRecording = useRef(false);
  useEffect(() => {
    if (audio.recording && !wasRecording.current) update({});
    wasRecording.current = audio.recording;
  }, [audio.recording, update]);
  function go(stage: number) {
    if (locked || audio.recording) return;
    audio.stop();
    audio.cancelRecording();
    update({
      ...(step === 4 ? { review: null } : {}),
      stage,
      ...(stage === 1 && step !== 1 ? { line: 0 } : {}),
    });
    window.scrollTo(0, 0);
  }
  function favorite({ en, zh, cue = "", context, speaker }: Phrase) {
    return (
      <StudyBookmark
        item={{ kind: "phrase", lessonId: lesson.id, en, zh, cue, context, speaker }}
        items={lib.study}
        save={save}
      />
    );
  }
  const ctx = { ...props, run, update, go, audio, translated, favorite };
  return (
    <main
      ref={host}
      className={"practice step-" + step}
      onClickCapture={(event) => {
        if (audio.recording && (event.target as Element).closest(".lookup-token")) {
          event.stopPropagation();
          notify("请先结束录音再查词。");
        }
      }}
    >
      <header className="practice-head">
        <button onClick={leave} className="back" disabled={audio.recording} aria-label="退出练习">
          <ArrowLeft size={22} />
          <span>{lesson.title}</span>
        </button>
        <div className="steps">
          {steps.slice(0, 4).map((name, i) => (
            <button
              aria-current={step === i ? "step" : undefined}
              disabled={locked || audio.recording || (offline && i > 0)}
              className={pastSteps > i ? "past" : ""}
              key={name}
              onClick={() => {
                if (step !== i) go(i);
              }}
            >
              <i>{pastSteps > i ? <Check size={14} /> : i + 1}</i>
              {name}
            </button>
          ))}
        </div>
        <div className="options">
          {step === 3 && (
            <button
              title="英文字幕"
              aria-label="英文字幕"
              className="icon toggle"
              aria-pressed={subtitles}
              onClick={() => showSubs(!subtitles)}
            >
              <Captions size={21} />
            </button>
          )}
          {step !== 2 && step !== 4 && (
            <button
              className="toggle"
              aria-label="中文翻译"
              title="中文翻译"
              aria-pressed={translated}
              onClick={() => translate(!translated)}
            >
              <Languages size={18} />
              <span>译文</span>
            </button>
          )}
        </div>
      </header>
      <motion.div
        className="activity"
        key={step}
        initial={{ opacity: 0.4, y: 5 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.2 }}
      >
        {step === 0 ? (
          <Listen {...ctx} />
        ) : step === 1 ? (
          <Shadow {...ctx} key={run.line} />
        ) : step === 2 ? (
          <Drills {...ctx} key={run.drill} />
        ) : step === 3 ? (
          <Roleplay {...ctx} subtitles={subtitles} />
        ) : (
          <Summary {...ctx} />
        )}
      </motion.div>
    </main>
  );
}

function Listen({ lesson, run, update, audio, translated, go, favorite, offline }: Context) {
  const [speed, rate] = useState(1);
  const speedRef = useRef(1);
  const [loop, repeat] = useState(false);
  const looping = useRef(false);
  const scroll = useRef<HTMLDivElement>(null);
  const token = useRef(0);
  const { lines } = lesson,
    idx = run.line;
  const [ended, end] = useState(false);
  function center(smooth: boolean) {
    const box = scroll.current,
      el = box?.querySelector<HTMLElement>(".current");
    if (box && el)
      box.scrollTo({
        top: el.offsetTop + el.offsetHeight / 2 - box.clientHeight / 2,
        behavior: smooth ? "smooth" : "instant",
      });
  }
  useEffect(() => {
    center(false);
    return () => {
      token.current++;
      audio.stop();
    };
  }, [audio.stop]);
  useEffect(() => {
    center(true);
  }, [idx, translated]);
  async function play(start: number, one = false) {
    const id = ++token.current;
    end(false);
    for (let i = start; i < lines.length;) {
      update({ line: i });
      if (!one && !looping.current && lines[i + 1]) {
        // Fetch only the next line. The server coalesces simultaneous requests.
        void fetch("/api/speech", {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-saylo-demo": "1" },
          body: JSON.stringify({ text: lines[i + 1].en, voice: (i + 1) % 2 }),
        }).catch(() => {});
      }
      const complete = await audio.speak(lines[i].en, (i % 2) as 0 | 1, speedRef.current, true);
      if (!complete || id !== token.current || one) return;
      if (!looping.current) i++;
    }
    end(true);
  }
  function toggle() {
    if (audio.playing) audio.pause();
    else if (audio.paused) audio.resume();
    else void play(ended ? 0 : idx);
  }
  function speedUp() {
    const newRate = speed === 1 ? 1.25 : speed === 1.25 ? 0.75 : 1;
    speedRef.current = newRate;
    rate(newRate);
    if (audio.playing) void play(idx);
    else if (audio.paused) audio.stop();
  }
  return (
    <>
      <div className="track">
        <span>{lesson.en}</span>
        <span>
          {idx + 1} / {lines.length}
        </span>
      </div>
      <div className="segments">
        {lines.map((l, i) => (
          <button
            key={i}
            className={i <= idx ? "on" : ""}
            onClick={() => play(i)}
            aria-label={"播放第" + (i + 1) + "句"}
          />
        ))}
      </div>
      <div className="lyrics" ref={scroll}>
        {lines.map((line, i) => (
          <div key={i} className={"lyric " + (idx === i ? "current" : "")}>
            <div className="line-copy">
              <button
                className="line-play"
                onClick={() => play(i, true)}
                aria-label={line.en}
                title="单独播放本句"
              >
                <Volume2 size={16} />
                <small>{i % 2 ? lesson.learner : lesson.partner}</small>
              </button>
              <strong lang="en">
                <Words text={line.en} />
              </strong>
              {translated && <span className="line-translation">{line.zh}</span>}
            </div>
            {idx === i && favorite({ ...line, ...beforeLine(lesson, i) })}
          </div>
        ))}
      </div>
      <footer className="desk listen-desk">
        <div className="player">
          <button className="speed" onClick={speedUp} aria-label="语速">
            {speed}×
          </button>
          <button
            onClick={() => play(idx - 1)}
            disabled={idx === 0}
            className="icon"
            aria-label="上一句"
          >
            <SkipBack size={21} fill="currentColor" />
          </button>
          <button
            onClick={toggle}
            className="main-play"
            aria-label={audio.playing ? "暂停" : "播放对话"}
          >
            {audio.playing ? (
              <Pause fill="currentColor" />
            ) : ended ? (
              <RotateCcw />
            ) : (
              <Play fill="currentColor" />
            )}
          </button>
          <button
            onClick={() => play(idx + 1)}
            disabled={idx === lines.length - 1}
            className="icon"
            aria-label="下一句"
          >
            <SkipForward size={21} fill="currentColor" />
          </button>
          <button
            className="icon toggle"
            aria-label="单句循环"
            title="单句循环"
            aria-pressed={loop}
            onClick={() => {
              looping.current = !loop;
              repeat(!loop);
            }}
          >
            <Repeat1 size={21} />
          </button>
        </div>
        {!offline && (
          <button className="primary" onClick={() => go(1)}>
            逐句跟读
            <ArrowRight size={18} />
          </button>
        )}
      </footer>
    </>
  );
}
function MicButton({
  audio,
  finish,
  busy,
  large = false,
}: {
  audio: Sound;
  finish: () => void;
  busy: boolean;
  large?: boolean;
}) {
  const { recording, recordingSeconds } = audio;
  useEffect(() => {
    if (recording && recordingSeconds >= 30) finish();
  }, [recordingSeconds, recording]);
  return (
    <button
      type="button"
      className={(large ? "main-play" : "icon mic") + (recording ? " recording" : "")}
      disabled={busy}
      aria-label={recording ? "结束录音" : "开始录音"}
      onClick={() => (recording ? finish() : audio.startRecording())}
    >
      {recording ? (
        <Square size={large ? 24 : 17} fill="currentColor" />
      ) : (
        <Mic size={large ? 28 : 21} />
      )}
    </button>
  );
}
function Shadow({
  lesson,
  run,
  update,
  go,
  audio,
  translated,
  lib,
  notify,
  favorite,
  collect,
}: Context) {
  const { line: i } = run,
    line = lesson.lines[i],
    last = i === lesson.lines.length - 1;
  const [clip, setClip] = useState<Blob>();
  const [feedback, setFeedback] = useState<Feedback>();
  const { busy, perform } = useJob(notify);
  const [failed, fail] = useState(false);
  useEffect(() => {
    void audio.speak(line.en, (i % 2) as 0 | 1, 1, true);
    return () => {
      audio.stop();
      audio.cancelRecording();
    };
  }, [audio.speak, audio.stop, audio.cancelRecording, line, i]);
  async function assess(blob: Blob) {
    fail(false);
    try {
      const result = await api<Feedback>("feedback/" + lesson.id + "?line=" + i, blob);
      setFeedback(result);
      if (result.recommend === true && result.words.length) {
        collect({
          kind: "shadow",
          lessonId: lesson.id,
          ...line,
          ...beforeLine(lesson, i),
          cue: result.words.join(" · ") + " — " + result.tip,
        });
      }
    } catch (e) {
      fail(true);
      notify(errorText(e));
    }
  }
  function finish() {
    void perform(async () => {
      const blob = await audio.finishRecording();
      if (!blob) return;
      setClip(blob);
      setFeedback(undefined);
      if (lib.connected) await assess(blob);
    });
  }
  return (
    <>
      <div className="track">
        <span>{lesson.en}</span>
        <span>
          {i + 1} / {lesson.lines.length}
        </span>
      </div>
      <div className="centered">
        <div className="role">
          {i % 2 ? lesson.learner : lesson.partner}
          {favorite({ ...line, ...beforeLine(lesson, i) })}
        </div>
        <h1 className="phrase" lang="en">
          <Words text={line.en} highlights={feedback?.words} />
        </h1>
        {translated && <p className="zh">{line.zh}</p>}
        <div className="record-controls">
          <button
            className="audition"
            disabled={audio.recording}
            onClick={() => audio.speak(line.en, (i % 2) as 0 | 1, 1, true)}
          >
            <Volume2 />
            原音
          </button>
          <MicButton audio={audio} large busy={busy} finish={finish} />
          <button
            className="audition"
            disabled={!clip || audio.recording}
            onClick={() => clip && audio.playClip(clip)}
          >
            <Headphones />
            回放
          </button>
        </div>
        <div className="caption">
          {busy ? (
            <>
              <Spinner />
              正在听你的跟读…
            </>
          ) : audio.recording ? (
            <>
              <Wave active />
              录音中 {audio.recordingSeconds}s · 点击结束
            </>
          ) : clip ? (
            "点击麦克风重新录制"
          ) : (
            "听一遍示范，点击麦克风跟读"
          )}
        </div>
        {feedback && (
          <div className="feedback">
            <strong>AI 跟读建议 {feedback.words.join(" · ")}</strong>
            <p>{feedback.tip}</p>
          </div>
        )}
        {failed && clip && (
          <button className="textlink" onClick={() => perform(() => assess(clip))}>
            重新获取建议
          </button>
        )}
        {!lib.connected && <p className="caption">连接 OpenRouter 后可获取 AI 跟读建议</p>}
      </div>
      <footer className="desk">
        <button
          className="textlink"
          disabled={!i || audio.recording || busy}
          onClick={() => update({ line: i - 1 })}
        >
          <ChevronLeft size={17} />
          上一句
        </button>
        <button
          className="primary"
          disabled={audio.recording || busy}
          onClick={() => (last ? go(2) : update({ line: i + 1 }))}
        >
          {last ? "句型替换" : clip ? "下一句" : "跳过"}
          <ArrowRight size={17} />
        </button>
      </footer>
    </>
  );
}
export function Composer({
  audio,
  connected,
  notify,
  disabled,
  onSend,
  placeholder,
}: {
  audio: Sound;
  connected: boolean;
  notify: Notify;
  disabled: boolean;
  onSend: (text: string) => Promise<boolean>;
  placeholder: string;
}) {
  const [text, set] = useState("");
  const { busy, perform } = useJob(notify);
  const input = useRef<HTMLInputElement>(null);
  const [retry, setRetry] = useState<Blob>();
  async function transcribe(blob: Blob) {
    try {
      const result = await api<{ text: string }>("transcribe", blob);
      set(result.text);
      setRetry(undefined);
      input.current?.focus();
    } catch (e) {
      setRetry(blob);
      throw e;
    }
  }
  function finish() {
    void perform(async () => {
      const blob = await audio.finishRecording();
      if (blob) await transcribe(blob);
    });
  }
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!text.trim() || busy || disabled || audio.recording) return;
    if (await onSend(text.trim())) {
      set("");
      setRetry(undefined);
    }
  }
  return (
    <div className="composer-wrap">
      <form className="composer" onSubmit={submit}>
        {connected && <MicButton audio={audio} finish={finish} busy={disabled || busy} />}
        {audio.recording ? (
          <div className="capturing">
            <Wave active /> {audio.recordingSeconds}s{" "}
            <button type="button" className="icon" onClick={audio.cancelRecording} aria-label="取消录音">
              <X size={17} />
            </button>
          </div>
        ) : (
          <input
            aria-label="英文回答"
            value={disabled ? "" : text}
            maxLength={500}
            onChange={(e) => set(e.target.value)}
            disabled={disabled || busy}
            ref={input}
            autoComplete="off"
            placeholder={busy ? "正在转写…" : placeholder}
          />
        )}
        <button
          disabled={!text.trim() || disabled || busy || audio.recording}
          className="icon send"
          aria-label="发送"
        >
          {busy || disabled ? <Spinner /> : <Send size={18} />}
        </button>
      </form>
      {retry && (
        <button className="textlink" onClick={() => perform(() => transcribe(retry))}>
          重试转写
        </button>
      )}
    </div>
  );
}
function Drills(ctx: Context) {
  const { lesson, run, go, update, audio, notify, lib, collect, favorite } = ctx;
  const i = run.drill,
    drill = lesson.drills[i],
    last = i === lesson.drills.length - 1;
  const [hint, show] = useState(false);
  const [result, check] = useState<DrillCheck>();
  const [answer, setAnswer] = useState("");
  const { busy, perform } = useJob(notify);
  const prior = beforeDrill(lesson, drill.pattern);
  useEffect(
    () => () => {
      audio.stop();
      audio.cancelRecording();
    },
    [audio.stop, audio.cancelRecording],
  );
  async function send(text: string) {
    let ok = false;
    await perform(async () => {
      const exact = norm(text) === norm(drill.example);
      const res = lib.connected
        ? await api<DrillCheck>("check/" + lesson.id, { index: i, answer: text })
        : {
            ok: exact,
            recommend: false,
            tip: exact ? "与示范一致。" : "可以对比参考表达，连接 OpenRouter 后可检查自由回答。",
            natural: drill.example,
          };
      setAnswer(text);
      check(res);
      update({});
      if (res.recommend === true && !res.ok) {
        collect({
          kind: "drill",
          lessonId: lesson.id,
          en: res.natural,
          zh: drill.task,
          cue: "你说的是 “" + text + "”。" + res.tip,
          ...prior,
        });
      }
      ok = true;
    });
    return ok;
  }
  function example(en: string, label: string) {
    return (
      <div className="example">
        <Words text={en} />
        <button
          className="icon"
          aria-label={label}
          disabled={audio.recording}
          onClick={() => audio.speak(en, 1)}
        >
          <Volume2 size={18} />
        </button>
        {favorite({ en, zh: drill.task, ...prior })}
      </div>
    );
  }
  return (
    <>
      <div className="track">
        <span>{lesson.en}</span>
        <span>
          {i + 1} / {lesson.drills.length}
        </span>
      </div>
      <div className="centered task">
        <div className="role">用英语试着说</div>
        <h1 className="task-title">{drill.task}</h1>
        <p className="pattern">
          <Words text={drill.pattern} />
        </p>
        <button className="textlink" aria-expanded={hint} onClick={() => show(!hint)}>
          <Lightbulb size={17} />
          {hint ? "隐藏参考答案" : "查看参考答案"}
        </button>
        {hint && example(drill.example, "朗读参考答案")}
        {result && (
          <div className="feedback">
            <strong>
              {result.ok ? "表达正确" : "参考表达"} · <Words text={answer} />
            </strong>
            <p>{result.tip}</p>
            {(!hint || norm(result.natural) !== norm(drill.example)) &&
              example(result.natural, "朗读自然表达")}
          </div>
        )}
      </div>
      <Composer
        {...{ audio, notify }}
        connected={lib.connected}
        disabled={busy}
        onSend={send}
        placeholder={lib.connected ? "说出或输入你的回答…" : "输入你的英文回答…"}
      />
      <footer className="desk">
        <button
          className="textlink"
          disabled={audio.recording || busy}
          onClick={() => (i ? update({ drill: i - 1 }) : go(1))}
        >
          <ChevronLeft size={17} />
          {i ? "上一题" : "返回跟读"}
        </button>
        <button
          className="primary"
          disabled={audio.recording || busy}
          onClick={() => (last ? go(3) : update({ drill: i + 1 }))}
        >
          {last ? "进入实战" : result ? "下一题" : "跳过此题"}
          <ArrowRight size={17} />
        </button>
      </footer>
    </>
  );
}
const MAX_TURNS = 38;

function Roleplay(ctx: Context & { subtitles: boolean }) {
  const { run, lesson, audio, translated, lib, notify, update, subtitles, collect, favorite } = ctx;
  const [help, show] = useState(false);
  const [goals, toggleGoals] = useState(true);
  const [error, fail] = useState("");
  const [finishing, finish] = useState(false);
  const [sending, display] = useState("");
  const { busy, perform } = useJob(notify);
  const chat = useRef<HTMLDivElement>(null);
  const mounted = useRef(true);
  const guided = !lib.connected;
  const { messages, achieved } = run;
  const turns = messages.filter((m) => m.role === "user").length;
  const scriptEnd = guided && turns >= lesson.lines.length / 2;
  const goalsMet = !guided && lesson.goals.every((_, i) => achieved.includes(i));
  useEffect(() => {
    mounted.current = true;
    if (messages.length && run.guided !== guided) {
      update({ guided, achieved: [], hint: "" }, "initialize");
    } else if (!messages.length) {
      const opening = lesson.lines[0];
      update({ messages: [{ ...opening, role: "assistant" }], guided }, "initialize");
      void audio.speak(opening.en, 0, 1, true);
    }
    return () => {
      mounted.current = false;
      audio.stop();
      audio.cancelRecording();
    };
  }, []);
  useEffect(() => {
    if (chat.current) chat.current.scrollTop = chat.current.scrollHeight;
  }, [messages, busy, help, translated, goals]);
  function mergeGoals(verified: number[] = []) {
    // Replies and the final review can add evidence, but never undo earlier credit.
    if (guided) return [];
    const confirmed = new Set([...achieved, ...verified]);
    return Array.from(lesson.goals.keys()).filter((i) => confirmed.has(i));
  }
  async function send(text: string) {
    let ok = false;
    await perform(async () => {
      if (turns >= MAX_TURNS) {
        notify("本次对话已达上限，请先完成复盘。");
        return;
      }
      audio.stop();
      fail("");
      show(false);
      const history: Message[] = [...messages, { role: "user", en: text, zh: "" }];
      const line = lesson.lines[(turns + 1) * 2];
      display(text);
      const response = guided
        ? line
          ? { ...line, achieved: [], hint: "" }
          : undefined
        : await api<Reply>("reply/" + lesson.id, { messages: history });
      if (!mounted.current) return;
      if (response) history.push({ role: "assistant", en: response.en, zh: response.zh });
      update({
        messages: history,
        achieved: mergeGoals(response?.achieved),
        hint: response?.hint ?? "",
      });
      if (response) void audio.speak(response.en, 0, 1, guided);
      ok = true;
    });
    display("");
    return ok;
  }
  function end(local = false) {
    void perform(async () => {
      audio.stop();
      audio.cancelRecording();
      fail("");
      finish(true);
      try {
        const { recovered, recommendation, ...review } =
          local || guided
            ? {
                recovered: [],
                recommendation: null,
                summary:
                  "本轮练习了 " +
                  turns +
                  " 次开口表达。回顾下方的重点句型，再试一次，看看能否用不同的方式表达。",
                suggestions: [],
              }
            : await api<ReviewResult>("review/" + lesson.id, { messages, achieved });
        if (mounted.current) {
          const suggestion = typeof recommendation === "number" && review.suggestions[recommendation];
          if (suggestion) {
            collect({
              kind: "expression",
              lessonId: lesson.id,
              en: suggestion.natural,
              zh: suggestion.reason,
              cue: "你说的是 “" + suggestion.original + "”。",
              ...beforeSuggestion(lesson, messages, suggestion.original),
            });
          }
          const finalGoals = mergeGoals(recovered);
          update({ review, stage: 4, guided, achieved: finalGoals });
          const added = finalGoals.length - achieved.length;
          if (added > 0) notify("复查后补记了 " + added + " 个目标");
        }
      } catch (e) {
        fail(errorText(e));
      } finally {
        finish(false);
      }
    });
  }
  return (
    <>
      <div className="goalbox">
        <button onClick={() => toggleGoals(!goals)} aria-expanded={goals}>
          <b>
            {guided ? "台词演练" : "实战任务"} · 你是{lesson.learner}
          </b>
          <span>
            {!guided && achieved.length + " / " + lesson.goals.length}
            <ChevronDown size={17} />
          </span>
        </button>
        {goals && (
          <div className="goals">
            {lesson.goals.map((goal, i) => (
              <span key={i} className={achieved.includes(i) ? "achieved" : ""}>
                <CircleCheck size={15} />
                {goal}
              </span>
            ))}
          </div>
        )}
        {guided && <p>按示范对话轮流练习。连接 OpenRouter 可自由对话。</p>}
      </div>
      <div className="chat" ref={chat}>
        {messages.map((m, i) => (
          <div key={i} className={"bubble " + m.role}>
            {m.role === "assistant" && <small>{lesson.partner}</small>}
            <div>
              {m.role === "user" ? (
                <Words text={m.en} />
              ) : (
                <>
                  <button
                    className="reply-play"
                    aria-label="播放对方回复"
                    disabled={audio.recording}
                    onClick={() => audio.speak(m.en, 0, 1, guided || !i)}
                  >
                    <Volume2 size={17} />
                    {!subtitles && <Wave />}
                  </button>
                  {subtitles && <Words text={m.en} />}
                  {favorite({ en: m.en, zh: m.zh, ...beforeMessage(lesson, messages, i) })}
                  {translated && <p>{m.zh}</p>}
                </>
              )}
            </div>
          </div>
        ))}
        {sending && (
          <div className="bubble user">
            <div>{sending}</div>
          </div>
        )}
        {busy && (
          <small className="caption">
            <Spinner />
            {finishing
              ? goalsMet || guided
                ? "正在生成复盘…"
                : "正在核对剩余目标并生成复盘…"
              : lesson.partner + "正在回复…"}
          </small>
        )}
      </div>
      {error && (
        <p className="notice">
          {error}{" "}
          <button disabled={audio.recording || busy} onClick={() => end(true)}>
            先看本地复盘
          </button>
        </p>
      )}
      {help && (
        <div className="help">
          {run.hint ||
            (lesson.lines[turns * 2 + 1] ? (
              <Words text={lesson.lines[turns * 2 + 1].en} />
            ) : (
              "用一句话向对方道谢。"
            ))}
        </div>
      )}
      <div className="chat-actions">
        <button className="textlink" onClick={() => show(!help)}>
          <Lightbulb size={17} />
          {help ? "收起提示" : "怎么回答？"}
        </button>
        <button
          className={goalsMet || scriptEnd ? "primary sm" : "textlink"}
          disabled={!turns || busy || audio.recording}
          onClick={() => end()}
        >
          {goalsMet ? "完成并复盘" : scriptEnd ? "查看复盘" : "结束对话"}
          <ArrowRight size={17} />
        </button>
      </div>
      {!scriptEnd && (
        <Composer
          audio={audio}
          notify={notify}
          connected={!guided}
          disabled={busy}
          onSend={send}
          placeholder={guided ? "输入你的英文回答…" : "点击录音，或输入英文回答…"}
        />
      )}
    </>
  );
}

function Summary({ run, lesson, update, favorite, next, audio, go, lib, offline }: Context) {
  const { review } = run;
  const completed = isComplete(run, lesson.goals.length);
  const turns = run.messages.filter((m) => m.role === "user").length;
  const canResume =
    !offline && !completed && turns < (lib.connected ? MAX_TURNS : lesson.lines.length / 2);
  return (
    <div className="summary">
      <div className="seal">{completed ? <Check size={29} /> : <Lightbulb size={27} />}</div>
      <h1>{completed ? "练习完成" : run.guided ? "台词演练" : "本次未达标"}</h1>
      <p>
        {lesson.title} ·{" "}
        {run.guided
          ? "未评估目标，连接 OpenRouter 后可进行实战"
          : "完成 " + run.achieved.length + " / " + lesson.goals.length + " 个目标"}
      </p>
      <div className="feedback">
        <strong>本次复盘</strong>
        <p>{review?.summary}</p>
        {!run.guided && (
          <div className="goals">
            {lesson.goals.map((s, i) => (
              <span key={i} className={run.achieved.includes(i) ? "achieved" : ""}>
                <CircleCheck size={15} />
                {s}
              </span>
            ))}
          </div>
        )}
      </div>
      {canResume && (
        <button className="primary continue-chat" onClick={() => go(3)}>
          继续对话 <ArrowRight size={17} />
        </button>
      )}
      {!!review?.suggestions.length && (
        <>
          <h3>表达建议</h3>
          {review.suggestions.map((s, i) => (
            <div key={i} className="suggestion">
              {favorite({
                en: s.natural,
                zh: s.reason,
                cue: s.original,
                ...beforeSuggestion(lesson, run.messages, s.original),
              })}
              <Words className="original" text={s.original} />
              <strong>
                <Words text={s.natural} />
              </strong>
              <p>{s.reason}</p>
            </div>
          ))}
        </>
      )}
      <h3>重点表达</h3>
      {lesson.drills.map((d) => (
        <div className="history" key={d.task}>
          <button className="icon" aria-label="朗读表达" onClick={() => audio.speak(d.example, 1)}>
            <Volume2 size={19} />
          </button>
          <div className="flex-1">
            <strong>
              <Words text={d.example} />
            </strong>
            <p>{d.task}</p>
          </div>
          {favorite({ en: d.example, zh: d.task, ...beforeDrill(lesson, d.pattern) })}
        </div>
      ))}
      <footer className="redo">
        <button
          className="secondary"
          disabled={offline}
          title={offline ? "联网后可重新挑战" : undefined}
          onClick={() => {
            audio.stop();
            update({ ...initial(), stage: 3 }, "reset");
            window.scrollTo(0, 0);
          }}
        >
          <RotateCcw size={17} />
          重新挑战
        </button>
        <button className="primary" onClick={next}>
          下一课 <ArrowRight size={17} />
        </button>
      </footer>
    </div>
  );
}
