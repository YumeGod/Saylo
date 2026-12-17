import { useEffect, useRef, useState } from "react";
import { ArrowRight, Check, CircleCheck, Layers, RotateCcw, Square, Volume2 } from "lucide-react";
import { reviewPlan } from "@/lib/device";
import { norm, type Card, type Check as Feedback, type Lesson, type StudyItem } from "@/lib/model";
import { api, Modal, errorText } from "./common";
import { useAudio } from "./audio";
import { Composer } from "./practice";
import "./study.css";

export type StudyProps = {
  items: StudyItem[];
  lessons: Card[];
  rate: (id: string, known: boolean) => Promise<unknown>;
  connected: boolean;
};

export function Study({ home = false, ...props }: StudyProps & { home?: boolean }) {
  const [now, setNow] = useState(Date.now);
  const [session, start] = useState<StudyItem[]>();
  const { queue, next } = reviewPlan(props.items, now);
  useEffect(() => {
    const refresh = () => setNow(Date.now());
    refresh();
    const timer =
      next === undefined
        ? undefined
        : window.setTimeout(refresh, Math.min(86_400_000, Math.max(40, next - Date.now() + 20)));
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [next, props.items]);
  const count = queue.length;
  return (
    <>
      {(!home || count > 0) && (
        <button
          className="study-row"
          onClick={() => {
            window.dispatchEvent(new Event("saylo:pause"));
            start(queue);
          }}
        >
          <Layers size={20} />
          <strong>今日复习</strong>
          <span>
            {count
              ? count + " 项待复习" + (count >= 4 ? " · 约 3 分钟" : "")
              : next !== undefined
                ? "本轮已完成"
                : "查看说明"}
          </span>
          <ArrowRight size={18} />
        </button>
      )}
      {session && <Session {...props} queue={session} close={() => start(undefined)} />}
    </>
  );
}

type TaskProps = Pick<StudyProps, "connected" | "rate"> & {
  item: StudyItem;
  title: string;
  last: boolean;
  advance: (known: boolean) => void;
};

// Older saved sentences have no preceding line. Read just the shared course,
// keeping the learner's private practice history on this device.
function useContextLine(item: StudyItem) {
  const [line, setLine] = useState({ context: item.context, speaker: item.speaker });
  useEffect(() => {
    if (item.context || (item.kind !== "phrase" && item.kind !== "shadow")) return;
    let current = true;
    void api<Lesson>("lesson/" + item.lessonId)
      .then((lesson) => {
        if (!current) return;
        const matches = lesson.lines.flatMap((line, i) => (norm(line.en) === norm(item.en) ? [i] : []));
        const [index] = matches;
        if (matches.length === 1 && index > 0)
          setLine({
            context: lesson.lines[index - 1].en,
            speaker: index % 2 ? lesson.partner : lesson.learner,
          });
      })
      .catch(() => {
        /* The Chinese task still works offline. */
      });
    return () => {
      current = false;
    };
  }, [item]);
  return line;
}

function Task({ item, title, last, connected, rate, advance }: TaskProps) {
  const [shown, reveal] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, fail] = useState("");
  const [result, showResult] = useState<Feedback & { answer: string }>();
  const [playing, setPlaying] = useState("");
  const audio = useAudio(connected, fail);
  const { context, speaker } = useContextLine(item);
  const activeTask = useRef(true);
  useEffect(() => {
    activeTask.current = true;
    return () => {
      activeTask.current = false;
    };
  }, []);
  const word = item.kind === "word";
  const correction = item.kind === "expression" && !!item.cue;
  const instruction = word
    ? "用这个" + (/\s/.test(item.en) ? "短语" : "词") + "说一句话"
    : correction
      ? "换个更自然的说法"
      : context
        ? "试着用英语回应"
        : "试着用英语表达";
  function listen(text: string, label: string, voice: 0 | 1 = 1) {
    const active = playing === text && audio.playing;
    return (
      <button
        className="icon accent"
        aria-label={active ? "停止朗读" : label}
        disabled={audio.recording}
        onClick={() => {
          if (active) return audio.stop();
          fail("");
          setPlaying(text);
          void audio.speak(text, voice);
        }}
      >
        {active ? <Square size={15} fill="currentColor" /> : <Volume2 size={20} />}
      </button>
    );
  }
  async function respond(answer: string) {
    if (busy) return false;
    fail("");
    setBusy(true);
    audio.stop();
    try {
      const feedback = await api<Feedback>("rehearse/" + item.lessonId, {
        kind: item.kind,
        en: item.en,
        zh: item.zh,
        context: word ? item.cue : context,
        answer,
      });
      // A closed review may already have been reopened in a new session.
      if (!activeTask.current) return false;
      await rate(item.id, feedback.ok);
      showResult({ ...feedback, answer });
      return true;
    } catch (e) {
      fail(errorText(e));
      return false;
    } finally {
      setBusy(false);
    }
  }
  async function selfRate(known: boolean) {
    if (busy) return;
    setBusy(true);
    try {
      await rate(item.id, known);
      advance(known);
    } catch (e) {
      fail(errorText(e));
      setBusy(false);
    }
  }
  return (
    <>
      <div className="study-prompt">
        <div className="study-scene">{title}</div>
        {context && !word && (
          <div className="study-context">
            <div>
              <small>{speaker || "对方"}</small>
              <strong lang="en">{context}</strong>
            </div>
            {listen(context, "播放对方的话", 0)}
          </div>
        )}
        {!result && (
          <>
            <p>{instruction}</p>
            <strong>{word ? item.en : correction ? item.cue : item.zh}</strong>
            {word && listen(item.en, "朗读单词或短语")}
          </>
        )}
        {result && (
          <div className="study-feedback" aria-live="polite">
            <div lang="en" className="study-reply">
              {result.answer}
            </div>
            <b className={result.ok ? "accent" : "practice-again"}>
              {result.ok ? "表达自然" : "再练一练"}
            </b>
            <p>{result.tip}</p>
            <div className="study-answer">
              <small>参考表达</small>
              <strong lang="en">{result.natural}</strong>
              {listen(result.natural, "朗读参考表达")}
            </div>
          </div>
        )}
        {shown && (
          <div className="study-answer">
            <strong>{word ? item.zh : item.en}</strong>
            {!word && listen(item.en, "朗读参考表达")}
            {word && item.cue ? (
              <p lang="en">{item.cue}</p>
            ) : (
              !word && <p>{correction ? item.zh : item.cue}</p>
            )}
          </div>
        )}
      </div>
      {result ? (
        <div className={result.ok ? "" : "pair"}>
          {!result.ok && (
            <button
              className="secondary sm"
              onClick={() => {
                audio.stop();
                fail("");
                showResult(undefined);
              }}
            >
              <RotateCcw size={16} />
              再试一次
            </button>
          )}
          <button
            className={"primary " + (result.ok ? "wide" : "sm")}
            onClick={() => advance(result.ok)}
          >
            {last ? "完成复习" : "下一项"}
            <ArrowRight size={17} />
          </button>
        </div>
      ) : shown ? (
        <div className="pair">
          <button className="secondary sm" disabled={busy} onClick={() => selfRate(false)}>
            <RotateCcw size={16} />
            还不熟
          </button>
          <button className="primary sm" disabled={busy} onClick={() => selfRate(true)}>
            <Check size={17} />
            记住了
          </button>
        </div>
      ) : (
        <>
          {connected && (
            <Composer
              audio={audio}
              notify={fail}
              connected
              disabled={busy}
              onSend={respond}
              placeholder="说出或输入英文回答"
            />
          )}
          <button
            className={connected ? "textlink study-reveal" : "primary wide"}
            disabled={busy || audio.recording}
            onClick={() => {
              audio.stop();
              audio.cancelRecording();
              fail("");
              reveal(true);
            }}
          >
            {word ? "查看释义" : "查看表达"}
          </button>
        </>
      )}
      {problem && (
        <p role="alert" className="error">
          {problem}
        </p>
      )}
    </>
  );
}

function Session({
  queue,
  close,
  lessons,
  items,
  ...props
}: StudyProps & { queue: StudyItem[]; close: () => void }) {
  const [index, setIndex] = useState(0);
  const [again, repeat] = useState(0);
  const item = queue[index];
  const body = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const dialog = body.current?.closest("dialog");
    const viewport = window.visualViewport;
    if (!dialog || !viewport) return;
    const fit = () => {
      const keyboard = window.innerHeight - viewport.height > 100 && viewport.scale === 1;
      dialog.style.bottom = keyboard
        ? Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop) + "px"
        : "";
      dialog.style.top = keyboard ? viewport.offsetTop + "px" : "";
      dialog.style.maxHeight = keyboard ? viewport.height - 16 + "px" : "";
      if (keyboard && dialog.contains(document.activeElement)) {
        dialog.querySelector("input:focus")?.scrollIntoView({ block: "nearest" });
      }
    };
    fit();
    viewport.addEventListener("resize", fit);
    return () => viewport.removeEventListener("resize", fit);
  }, []);
  const { next } = reviewPlan(items);
  const advance = (known: boolean) => {
    if (!known) repeat((n) => n + 1);
    setIndex((n) => n + 1);
  };
  return (
    <Modal title="今日复习" close={close}>
      <div ref={body} className="study-body">
        {item ? (
          <>
            <div className="study-meta">
              <div className="study-track" aria-hidden>
                {queue.map((entry, i) => (
                  <i key={entry.id} className={i <= index ? "filled" : ""} />
                ))}
              </div>
              <span>
                {index + 1} / {queue.length}
              </span>
            </div>
            <Task
              key={item.id}
              item={item}
              title={lessons.find((l) => l.id === item.lessonId)?.title ?? "日常会话"}
              {...props}
              last={index === queue.length - 1}
              advance={advance}
            />
          </>
        ) : (
          <>
            {queue.length || next !== undefined ? (
              <>
                <CircleCheck size={34} className="accent" />
                <h3>{queue.length ? "本轮复习完成" : "暂时没有待复习的内容"}</h3>
                <p>
                  {again > 0
                    ? again + " 项还不熟的内容将在 10 分钟后再出现。"
                    : next !== undefined
                      ? "下次复习时间为 " +
                        new Date(next).toLocaleString("zh-CN", {
                          month: "long",
                          day: "numeric",
                          hour: "2-digit",
                          minute: "2-digit",
                        }) +
                        "。"
                      : "今天的复习都做完了。"}
                </p>
              </>
            ) : (
              <>
                <Layers className="accent" size={32} />
                <h3>从表达本开始复习</h3>
                <p>点书签收藏单词、短语和句子。AI 也会帮你记下容易造成误解的表达。</p>
                <p>每天最多 6 项，优先练习常错的表达。只想留着查阅时，可以在表达本里设为「仅收藏」。</p>
              </>
            )}
            <button className="primary wide" onClick={close}>
              知道了
            </button>
          </>
        )}
      </div>
    </Modal>
  );
}
