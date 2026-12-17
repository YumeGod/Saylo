import { useEffect, useState, type FormEvent } from "react";
import {
  ArrowRight,
  AudioLines,
  BookOpen,
  Bookmark,
  Check,
  ChevronRight,
  CircleCheck,
  Clock3,
  Flame,
  Headphones,
  House,
  LayoutGrid,
  Pause,
  Play,
  Plus,
  Search,
  Settings2,
  Sparkles,
  UserRound,
  Volume2,
  WandSparkles,
  X,
} from "lucide-react";
import { categories, dayKey, norm, steps, type Idea, type Lesson, type Library } from "@/lib/model";
import { api, Art, errorText, Wave, type Notify } from "./common";
import { ExpressionBook, type BookActions } from "./book";
import { Study, type StudyProps } from "./study";
import { useAudio } from "./audio";

type Open = (item: Idea) => void;
export type HubProps = BookActions & {
  lib: Library;
  study: StudyProps;
  open: Open;
  notify: Notify;
  custom: () => void;
};
const tabs = [
  { id: "home", label: "首页", Icon: House },
  { id: "library", label: "场景库", Icon: LayoutGrid },
  { id: "me", label: "我的", Icon: UserRound },
];

export function Header({ tab, lib, settings }: { tab: string; lib: Library; settings: () => void }) {
  return (
    <header className="shell-header">
      <div className="wrap hrow">
        <a href="#home" className="brand">
          <img alt="" src="/mark.svg" width={40} height={40} />
          Saylo
        </a>
        <nav>
          {tabs.map(({ id, label, Icon }) => (
            <a key={id} href={"#" + id} aria-current={tab === id ? "page" : undefined}>
              <Icon size={19} strokeWidth={2} />
              {label}
            </a>
          ))}
        </nav>
        <div className="controls">
          <a href="#me" className="days" title="累计学习天数">
            <Flame size={20} color="#fb8742" fill="#ffae56" />
            {lib.days} 天
          </a>
          <button aria-label="设置" title="设置" className="icon" onClick={settings}>
            <Settings2 size={22} />
          </button>
        </div>
      </div>
    </header>
  );
}
export function Hero({ lib, open, notify }: HubProps) {
  const playing = useAudio(lib.connected, notify);
  const next = lib.progress.find((p) => !p.done);
  const card =
    lib.lessons.find((l) => l.id === next?.id) ??
    lib.lessons.find((l) => !l.added && !lib.progress.some((p) => p.id === l.id && p.done)) ??
    lib.lessons[0];
  const coffee = card.id === "food-1";
  const [previewing, setPreviewing] = useState(false);
  async function preview() {
    if (playing.playing || playing.paused) {
      playing.stop();
      return;
    }
    setPreviewing(true);
    try {
      const lesson = await api<Lesson>("lesson/" + card.id);
      if (await playing.speak(lesson.lines[0].en, 0, 1, true))
        await playing.speak(lesson.lines[1].en, 1, 1, true);
    } catch (e) {
      notify(errorText(e));
    } finally {
      setPreviewing(false);
    }
  }
  return (
    <section className={"feature " + (coffee ? "coffee" : "alternate")}>
      {!coffee && <Art item={card} />}
      <div className="feature-copy">
        <span className="eyebrow">
          <AudioLines size={18} strokeWidth={2.5} />
          {next ? "继续学习" : "今日练习"}
        </span>
        <h1 lang="en" className={card.en.length > 23 ? "long" : ""}>
          {card.en}
        </h1>
        <div className="subtitle">
          <strong>{card.title}</strong>
          <span className="time">
            <Clock3 size={15} />
            {next ? steps[next.run.stage] : "约 6 分钟"}
          </span>
        </div>
        <div className="hero-bottom">
          <button
            className="primary start"
            onClick={() => {
              playing.stop();
              open(card);
            }}
          >
            <Play size={17} fill="currentColor" />
            {next ? "继续练习" : "开始练习"}
          </button>
          <button
            aria-label={previewing ? "停止试听" : "试听对话"}
            className="sample"
            onClick={preview}
            disabled={previewing && !playing.playing}
          >
            {previewing ? <Pause size={17} fill="currentColor" /> : <Volume2 size={19} />}
            <Wave active={previewing} />
          </button>
        </div>
      </div>
    </section>
  );
}
function Tile({ item, open, lib }: { item: Idea; open: Open; lib: Library }) {
  const id = "id" in item ? item.id : undefined;
  const progress = lib.progress.find((p) => p.id === id);
  return (
    <button className="tile" onClick={() => open(item)}>
      <span className="tile-cover">
        {id === "food-1" ? <span className="coffee-thumb" /> : <Art item={item} />}
        <span className="miniPlay">
          {progress?.done ? <Check size={15} /> : <Play size={13} fill="currentColor" />}
        </span>
      </span>
      <strong>{item.title}</strong>
      <span lang="en">{item.en}</span>
    </button>
  );
}
export function Home(
  props: HubProps & {
    ideas: Idea[];
    loading: boolean;
    dailyError: string;
    refresh: () => void;
    generate: (prompt: string) => void;
  },
) {
  const { lib, open, ideas, loading, dailyError, refresh, generate } = props;
  const [draft, setDraft] = useState("");
  const picks = ideas.length
    ? ideas
    : ["transit-1", "shopping-3", "travel-1", "social-2", "home-1"].map((id) =>
        lib.lessons.find((l) => l.id === id)!,
      );
  function submit(e: FormEvent) {
    e.preventDefault();
    if (draft.trim()) generate(draft.trim());
    else props.custom();
  }
  return (
    <>
      <Hero {...props} />
      <Study {...props.study} home />
      <section className="recommendations">
        <div className="section-title">
          <h2>
            <Sparkles size={23} className="accent" strokeWidth={2.1} />
            {ideas.length || loading ? "今日推荐" : "精选场景"}
          </h2>
          <a href="#library" className="textlink">
            全部场景
            <ChevronRight size={17} />
          </a>
        </div>
        {dailyError && (
          <p className="notice">
            {dailyError} <button onClick={refresh}>重新获取</button>
          </p>
        )}
        <div className="tiles daily">
          {loading && !ideas.length
            ? Array.from({ length: 5 }, (_, i) => (
                <div className="skeleton" key={i} aria-label="正在准备推荐" />
              ))
            : picks.map((p) => (
                <Tile
                  key={p.title}
                  item={lib.lessons.find((l) => l.title === p.title) ?? p}
                  open={open}
                  lib={lib}
                />
              ))}
        </div>
      </section>
      <form className="custom-bar" onSubmit={submit}>
        <label htmlFor="topic">
          <WandSparkles size={22} />
          自定义场景
        </label>
        <input
          id="topic"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder="想练什么？比如，和房东商量提前退租…"
          maxLength={350}
        />
        <button className="generate">
          生成场景 <ArrowRight size={17} />
        </button>
      </form>
      <p className="share-note">生成的课程会加入共享场景库，请勿输入个人信息。</p>
    </>
  );
}

export function LibraryView({ lib, open, custom }: HubProps) {
  const [search, setSearch] = useState("");
  const [group, setGroup] = useState("");
  const [status, setStatus] = useState("全部状态");
  const visible = lib.lessons.filter((l) => {
    const p = lib.progress.find((x) => x.id === l.id);
    const match =
      status === "全部状态" ||
      (status === "已完成"
        ? p?.done
        : status === "未开始"
          ? !p
          : status === "学习中"
            ? p && !p.done
            : l.added > 0);
    return (
      match &&
      (!group || group === l.category) &&
      norm(l.en + l.title + categories[l.category]).includes(norm(search))
    );
  });
  const sorted = group
    ? visible
    : visible.sort(
        (a, b) =>
          b.added - a.added || (!a.added ? Number(a.id.split("-")[1]) - Number(b.id.split("-")[1]) : 0),
      );
  return (
    <div className="subpage">
      <div className="section-title">
        <h1>
          场景库 <small>{lib.lessons.length}</small>
        </h1>
        <button className="primary sm" onClick={custom}>
          <Plus size={17} />
          自定义场景
        </button>
      </div>
      <div className="searchrow">
        <label className="search">
          <Search size={19} />
          <input
            placeholder="搜索中文或英文场景"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          {search && (
            <button onClick={() => setSearch("")} aria-label="清空搜索">
              <X size={16} />
            </button>
          )}
        </label>
        <select aria-label="学习状态" value={status} onChange={(e) => setStatus(e.target.value)}>
          {["全部状态", "未开始", "学习中", "已完成", "AI 生成"].map((s) => (
            <option key={s}>{s}</option>
          ))}
        </select>
      </div>
      <div className="chips">
        {Object.entries({ "": "全部", ...categories }).map(([id, label]) => (
          <button key={id} aria-pressed={group === id} onClick={() => setGroup(id)}>
            {label}
          </button>
        ))}
      </div>
      {sorted.length ? (
        <div className="tiles">
          {sorted.map((item) => (
            <Tile key={item.id} {...{ item, open, lib }} />
          ))}
        </div>
      ) : (
        <Empty icon={<Search />}>没有匹配的场景，换个筛选条件试试。</Empty>
      )}
    </div>
  );
}
function Empty({ icon, children }: { icon: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="empty">
      {icon}
      <p>{children}</p>
      <a href="#library" className="textlink">
        浏览场景库 <ArrowRight size={16} />
      </a>
    </div>
  );
}
export function Profile({ lib, open, notify, save, edit, study }: HubProps) {
  const [book, setBook] = useState(false);
  const stats = [
    ["学习天数", lib.days],
    ["完成场景", lib.progress.filter((p) => p.done).length],
    ["积累表达", lib.study.length],
  ];
  return (
    <div className="subpage profile">
      <h1>我的学习</h1>
      <div className="stats">
        {stats.map(([title, n]) => (
          <div key={title}>
            <b>{n}</b>
            <span>{title}</span>
          </div>
        ))}
      </div>
      <Study {...study} />
      <div className="chips profile-tabs">
        <button aria-pressed={!book} onClick={() => setBook(false)}>
          <BookOpen size={17} />
          学习记录
        </button>
        <button aria-pressed={book} onClick={() => setBook(true)}>
          <Bookmark size={17} />
          表达本
        </button>
      </div>
      {book ? (
        <ExpressionBook lib={lib} save={save} edit={edit} notify={notify} />
      ) : lib.progress.length ? (
        lib.progress.map((p) => {
          const item = lib.lessons.find((l) => l.id === p.id)!;
          return (
            <button key={p.id} className="history" onClick={() => open(item)}>
              <span className="tinyart">
                {p.id === "food-1" ? <span className="coffee-thumb" /> : <Art item={item} />}
              </span>
              <div className="flex-1">
                <strong>{item.title}</strong>
                <p>
                  {dayKey(new Date(p.updated))} · {steps[p.run.stage]}
                </p>
              </div>
              {p.done && <CircleCheck size={20} className="accent" />}
              <ChevronRight size={19} />
            </button>
          );
        })
      ) : (
        <Empty icon={<Headphones />}>完成第一场练习，开始记录学习进度。</Empty>
      )}
    </div>
  );
}
