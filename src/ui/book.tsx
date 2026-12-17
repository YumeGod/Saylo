import { useState } from "react";
import { Bookmark, Ellipsis, ListRestart, Square, Trash2, Volume2 } from "lucide-react";
import { isMastered, type Library, type StudyInput, type StudyItem } from "@/lib/model";
import { Modal, type Notify } from "./common";
import { useAudio } from "./audio";
import "./book.css";

export type BookActions = {
  save: (item: StudyInput) => void;
  edit: (id: string, action: "pause" | "resume" | "remove") => void;
};

const filters = [
  { name: "全部", matches: () => true, empty: "在练习中点收藏，单词、短语和句子都会出现在这里。" },
  {
    name: "我的收藏",
    matches: (item: StudyItem) => item.bookmarked,
    empty: "你主动收藏的表达会出现在这里。",
  },
  {
    name: "AI 推荐",
    matches: (item: StudyItem) => item.recommended,
    empty: "练习时，AI 只会收录容易造成误解的表达。",
  },
  { name: "已掌握", matches: isMastered, empty: "连续三次复习通过的表达会出现在这里。" },
];

function schedule(item: StudyItem) {
  if (item.paused) return "仅收藏";
  if (item.due <= Date.now()) return "等待复习";
  return (
    "下次复习 " +
    new Date(item.due).toLocaleString("zh-CN", {
      month: "long",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    })
  );
}

export function ExpressionBook({
  lib,
  notify,
  save,
  edit,
}: BookActions & { lib: Library; notify: Notify }) {
  const [filter, select] = useState(0);
  const [playing, setPlaying] = useState("");
  const [selected, manage] = useState("");
  const audio = useAudio(lib.connected, notify);
  const entries = lib.study.filter(filters[filter].matches);
  const current = lib.study.find((item) => item.id === selected);

  function act(action: "pause" | "resume" | "remove") {
    edit(selected, action);
    manage("");
  }
  return (
    <section className="book" aria-label="表达本">
      <div className="book-filters" role="group" aria-label="筛选表达">
        {filters.map((option, i) => (
          <button
            key={option.name}
            aria-pressed={filter === i}
            onClick={() => {
              audio.stop();
              select(i);
            }}
          >
            {option.name}
          </button>
        ))}
      </div>
      {entries.length === 0 && (
        <div className="empty">
          <Bookmark />
          {filters[filter].empty}
        </div>
      )}
      {entries.map((item) => {
        const active = audio.playing && playing === item.id;
        return (
          <article key={item.id} className="book-entry">
            <button
              className="icon sound"
              aria-label={active ? "停止朗读" : "朗读表达"}
              onClick={() => {
                if (active) return audio.stop();
                setPlaying(item.id);
                void audio.speak(item.en, 1);
              }}
            >
              {active ? <Square size={15} fill="currentColor" /> : <Volume2 size={19} />}
            </button>
            <button
              className="entry-copy"
              onClick={() => {
                audio.stop();
                manage(item.id);
              }}
            >
              <strong lang="en">{item.en}</strong>
              <span>{item.zh}</span>
              {(item.paused || isMastered(item)) && <small>{item.paused ? "仅收藏" : "已掌握"}</small>}
            </button>
            <button
              className={"icon" + (item.bookmarked ? " accent" : "")}
              aria-label={item.bookmarked ? "取消收藏" : "收藏表达"}
              aria-pressed={item.bookmarked}
              onClick={() => {
                if (active) audio.stop();
                save(item);
              }}
            >
              <Bookmark size={18} fill={item.bookmarked ? "currentColor" : "none"} />
            </button>
            <button
              className="icon"
              aria-label="管理表达"
              aria-haspopup="dialog"
              onClick={() => {
                audio.stop();
                manage(item.id);
              }}
            >
              <Ellipsis size={19} />
            </button>
          </article>
        );
      })}
      {current && (
        <Modal title="管理表达" close={() => manage("")}>
          <div className="entry-detail">
            <div className="entry-meta">
              <span>{lib.lessons.find((c) => c.id === current.lessonId)?.title}</span>
              <span>{schedule(current)}</span>
            </div>
            <strong lang="en">{current.en}</strong>
            <p>{current.zh}</p>
            {current.cue && <p className="entry-cue">{current.cue}</p>}
            <button className="entry-action" onClick={() => act(current.paused ? "resume" : "pause")}>
              {current.paused ? <ListRestart size={18} /> : <Bookmark size={18} />}
              {current.paused ? "恢复复习" : "仅收藏，不复习"}
            </button>
            <button className="entry-action remove" onClick={() => act("remove")}>
              <Trash2 size={18} />
              从表达本移除
            </button>
          </div>
        </Modal>
      )}
    </section>
  );
}
