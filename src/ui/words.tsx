import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { Bookmark, RotateCcw, Square, Volume2 } from "lucide-react";
import { norm, studyId, type Definition, type StudyInput, type StudyItem } from "@/lib/model";
import { api, errorText, Modal, Spinner, type Notify } from "./common";
import { useAudio } from "./audio";
import "./words.css";

type Query = { word: string; sentence: string };
type Selection = Query & { index: number };
type Props = {
  lessonId: string;
  connected: boolean;
  notify: Notify;
  save: (item: StudyInput) => void;
  items: StudyItem[];
};
const Lookup = createContext<((query: Selection) => void) | null>(null);
const token = /([a-z]+(?:['’-][a-z]+)*)/i;
const maxPhraseWords = 6;
const phrase = new RegExp(`^${token.source}(?: ${token.source}){0,${maxPhraseWords - 1}}$`, "i");

export function StudyBookmark({
  item,
  items,
  save,
  showLabel = false,
}: Pick<Props, "items" | "save"> & { item: StudyInput; showLabel?: boolean }) {
  const id = studyId(item);
  const saved = items.some((entry) => entry.id === id && entry.bookmarked);
  const label = saved
    ? "取消收藏"
    : item.kind !== "word"
      ? "收藏表达"
      : item.en.includes(" ")
        ? "收藏短语"
        : "收藏单词";
  return (
    <button
      type="button"
      className={showLabel ? "primary wide word-bookmark" : "icon favorite" + (saved ? " accent" : "")}
      aria-label={label}
      title={label}
      aria-pressed={saved}
      onClick={() => save(item)}
    >
      <Bookmark size={19} fill={saved ? "currentColor" : "none"} />
      {showLabel && label}
    </button>
  );
}

export function Words({
  text,
  className = "",
  highlights,
}: {
  text: string;
  className?: string;
  highlights?: string[];
}) {
  const open = useContext(Lookup);
  return (
    <span lang="en" className={"word-text " + className}>
      {open
        ? text.split(token).map((part, i) =>
            i % 2 === 0 ? (
              part
            ) : (
              <button
                type="button"
                aria-haspopup="dialog"
                className={
                  "lookup-token" + (highlights?.some((w) => norm(w) === norm(part)) ? " highlight" : "")
                }
                key={i}
                onClick={(event) => {
                  event.stopPropagation();
                  window.dispatchEvent(new Event("saylo:lookup"));
                  open({ word: part, sentence: text, index: i });
                }}
              >
                {part}
              </button>
            ),
          )
        : text}
    </span>
  );
}

// Keep only a digest of the source sentence, which can come from a private conversation.
const store = "saylo.words.v1";
type Cached = { id: string; value: Definition };
function read(): Cached[] {
  try {
    const entries = JSON.parse(localStorage.getItem(store) || "[]");
    return Array.isArray(entries)
      ? entries.filter((entry) =>
          ["meaning", "ipa", "example", "translation"].every(
            (key) => typeof entry?.value?.[key] === "string",
          ),
        )
      : [];
  } catch {
    return [];
  }
}

const pending = new Map<string, Promise<Definition>>();
async function define(query: Query, connected: boolean) {
  const raw = JSON.stringify([query.word, query.sentence]);
  const hash = await crypto.subtle?.digest("SHA-256", new TextEncoder().encode(raw));
  const id = hash && btoa(String.fromCharCode(...new Uint8Array(hash)));
  const found = id && read().find((entry) => entry.id === id);
  if (found) return found.value;
  if (!connected) return;
  const active = pending.get(raw);
  if (active) return active;
  const job = api<Definition>("define", query)
    .then((value) => {
      if (id) {
        try {
          localStorage.setItem(store, JSON.stringify([{ id, value }, ...read()].slice(0, 250)));
        } catch {
          // Private browsing and storage limits shouldn't block a lookup.
        }
      }
      return value;
    })
    .finally(() => pending.delete(raw));
  pending.set(raw, job);
  return job;
}

// Small offline glossary for the first lesson. Don't guess a sentence-specific sense.
const glossary = new Map<string, [string, string, string, string]>([
  ["hi", ["嗨，你好", "haɪ", "Hi, how's it going?", "嗨，最近怎么样？"]],
  ["could", ["可以，能（礼貌地提出请求）", "kʊd", "Could you help me?", "可以帮我一下吗？"]],
  ["iced", ["加冰的，冰镇的", "aɪst", "Can I get an iced tea?", "我能来一杯冰茶吗？"]],
  ["latte", ["拿铁咖啡", "ˈlɑːteɪ", "A large latte, please.", "麻烦来一杯大杯拿铁。"]],
  ["iced latte", ["冰拿铁", "aɪst ˈlɑːteɪ", "I'd like an iced latte.", "我想要一杯冰拿铁。"]],
  ["coffee", ["咖啡", "ˈkɑːfi", "Do you drink coffee?", "你喝咖啡吗？"]],
  ["please", ["请，麻烦了", "pliːz", "Two tickets, please.", "麻烦给我两张票。"]],
  ["size", ["大小，尺寸", "saɪz", "What size do you need?", "你需要什么尺寸？"]],
  ["medium", ["中等的，中号的", "ˈmiːdiəm", "I'll have a medium coffee.", "我要一杯中杯咖啡。"]],
  ["milk", ["牛奶，奶", "mɪlk", "Do you take milk in your tea?", "你喝茶加奶吗？"]],
  ["oat", ["燕麦", "oʊt", "Do you have oat milk?", "有燕麦奶吗？"]],
  ["oat milk", ["燕麦奶", "oʊt mɪlk", "Could I get oat milk instead?", "可以换成燕麦奶吗？"]],
  ["thanks", ["谢谢", "θæŋks", "Thanks for the ride!", "谢谢你送我！"]],
]);

function WordCard({
  query,
  close,
  connected,
  save,
  items,
  lessonId,
  notify,
}: Props & { query: Selection; close: () => void }) {
  const [value, setValue] = useState<Definition>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [attempt, retry] = useState(0);
  const [clip, setClip] = useState("");
  const audio = useAudio(connected, notify);
  const { sentence, index } = query;
  const [word, choose] = useState(query.word);
  const [picking, setPicking] = useState(false);
  const expanded = word !== query.word;
  // Anchor on the tapped occurrence, even when a word repeats. Selecting the
  // opposite endpoint makes just one request, with no intermediate lookups.
  const parts = sentence.split(token);
  const options = parts.flatMap((part, i) => {
    if (!(i % 2) || Math.abs(i - index) / 2 >= maxPhraseWords) return [];
    const text = parts.slice(Math.min(i, index), Math.max(i, index) + 1).join("");
    return text.length <= 80 && phrase.test(text) ? [{ i, part, text }] : [];
  });
  function select(text: string) {
    audio.stop();
    setClip("");
    setPicking(false);
    setLoading(true);
    setError("");
    setValue(undefined);
    choose(text);
  }
  useEffect(() => {
    let current = true;
    define({ word, sentence }, connected)
      .then((result) => {
        if (current) setValue(result);
      })
      .catch((reason) => {
        if (current) setError(errorText(reason));
      })
      .finally(() => {
        if (current) setLoading(false);
      });
    return () => {
      current = false;
    };
  }, [word, sentence, connected, attempt]);

  function listen(text: string, label: string) {
    const active = clip === text && audio.playing;
    return (
      <button
        type="button"
        className="icon"
        aria-label={active ? "停止" + label : label}
        onClick={() => {
          if (active) return audio.stop();
          setClip(text);
          void audio.speak(text, 0, text === word ? 0.9 : 1);
        }}
      >
        {active ? <Square size={15} fill="currentColor" /> : <Volume2 size={20} />}
      </button>
    );
  }
  const local = glossary.get(word.toLowerCase());
  const entry =
    value ||
    (!loading && local
      ? {
          meaning: local[0],
          ipa: local[1],
          example: local[2],
          translation: local[3],
        }
      : null);

  return (
    <Modal close={close} title={word}>
      <section className="word-card">
        <div className="word-sound">
          {listen(word, expanded ? "朗读短语" : "朗读单词")}
          <span>美</span>
          {entry && <span lang="en">/{entry.ipa.replace(/^[/\[]|[/\]]$/g, "")}/</span>}
          {expanded ? (
            <button type="button" className="textlink" onClick={() => select(query.word)}>
              返回单词
            </button>
          ) : (
            options.length > 1 && (
              <button
                type="button"
                className="textlink"
                aria-expanded={picking}
                onClick={() => setPicking(!picking)}
              >
                {picking ? "收起" : "选短语"}
              </button>
            )
          )}
        </div>
        {picking && (
          <div className="phrase-picker">
            <p>再点一个词，查两个词连起来的短语</p>
            {options.map(({ i, part, text }) => (
              <button
                type="button"
                key={i}
                disabled={i === index}
                aria-label={i === index ? part : "查询 " + text}
                onClick={() => select(text)}
              >
                {part}
              </button>
            ))}
          </div>
        )}
        <div aria-live="polite">
          {loading && (
            <p className="word-progress">
              <Spinner />
              正在查询句中含义…
            </p>
          )}
          {entry && (
            <>
              <p className="word-meaning">
                {!value && <small>常用义</small>}
                {entry.meaning}
              </p>
              <div className="word-example">
                <div>
                  <strong lang="en">{entry.example}</strong>
                  <p>{entry.translation}</p>
                </div>
                {listen(entry.example, "朗读例句")}
              </div>
            </>
          )}
          {!loading && !entry && (
            <div className="word-example">
              <strong lang="en">{sentence}</strong>
              {listen(sentence, "朗读原句")}
            </div>
          )}
          {error ? (
            <p className="error">
              {error}{" "}
              <button
                type="button"
                className="textlink"
                onClick={() => {
                  setLoading(true);
                  setError("");
                  retry((n) => n + 1);
                }}
              >
                <RotateCcw size={15} /> 重试
              </button>
            </p>
          ) : (
            !loading &&
            !value && (
              <p>
                {navigator.onLine
                  ? "服务端连接 OpenRouter 后可查看句中含义。"
                  : "联网后可查询句中含义。"}
              </p>
            )
          )}
        </div>
        {entry && (
          <StudyBookmark
            showLabel
            save={save}
            items={items}
            item={{ lessonId, kind: "word", en: word, zh: entry.meaning, cue: sentence }}
          />
        )}
      </section>
    </Modal>
  );
}

export function WordProvider({ children, ...props }: Props & { children: ReactNode }) {
  const [query, open] = useState<Selection>();
  return (
    <Lookup.Provider value={open}>
      {children}
      {query && <WordCard {...props} query={query} close={() => open(undefined)} />}
    </Lookup.Provider>
  );
}
