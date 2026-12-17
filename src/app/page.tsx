"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { Download, Sparkles, WifiOff } from "lucide-react";
import { MotionConfig, motion } from "motion/react";
import { initial, norm, type Idea, type Library, type Lesson, type Catalog } from "@/lib/model";
import { api, errorText, Modal, Wave } from "@/ui/common";
import { Header, Home, LibraryView, Profile } from "@/ui/hub";
import { WordProvider } from "@/ui/words";
import { Settings, Unlock } from "@/ui/settings";
import { useDevice } from "@/ui/useDevice";
import { Practice } from "@/ui/practice";

type InstallEvent = Event & { prompt: () => Promise<void> };
export default function Saylo() {
  const [catalog, setCatalog] = useState<Catalog>();
  const [locked, lock] = useState(false);
  const [page, setPage] = useState("");
  const [lesson, setLesson] = useState<Lesson>();
  const [failure, setFailure] = useState("");
  const [toast, setToast] = useState("");
  const toastTimer = useRef<number>(0);
  const notify = useCallback((msg: string) => {
    setToast(msg);
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(""), 4000);
  }, []);
  const { profile, load, persist, collect, save, edit, restore, rate } = useDevice(notify);
  const lib: Library | undefined =
    catalog && profile
      ? {
          ...catalog,
          days: profile.dates.length,
          study: profile.study,
          progress: profile.progress.filter((p) => catalog.lessons.some((l) => l.id === p.id)),
        }
      : undefined;
  const [ideas, setIdeas] = useState<Idea[]>([]);
  const [loading, setLoading] = useState(true);
  const [dailyError, setDailyError] = useState("");
  const [retry, setRetry] = useState(0);
  const [modal, setModal] = useState<"" | "settings" | "custom" | "generating">("");
  const [draft, setDraft] = useState("");
  const [install, setInstall] = useState<InstallEvent>();
  const [standalone, setStandalone] = useState(false);
  const [disconnected, setOffline] = useState(false);
  const offline = disconnected || !!lib?.offline;
  const back = useRef("home");
  const busy = useRef(false);
  const background = useRef(false);
  const [problem, setProblem] = useState("");
  const refresh = () => setRetry((n) => n + 1);
  const fetchLib = useCallback(async () => {
    const value = await api<Catalog>("library");
    setCatalog(value);
    return value;
  }, []);
  useEffect(() => {
    const onLock = () => lock(true);
    window.addEventListener("saylo:locked", onLock);
    const nav = () => {
      if (busy.current) background.current = true;
      setPage(window.location.hash.slice(1) || "home");
      setFailure("");
      setModal("");
      window.scrollTo(0, 0);
    };
    const connection = () => {
      setOffline(!navigator.onLine);
      if (navigator.onLine) {
        void fetchLib().catch((error) => notify(errorText(error)));
      }
    };
    const prompt = (event: Event) => {
      event.preventDefault();
      setInstall(event as InstallEvent);
    };
    setOffline(!navigator.onLine);
    setStandalone(matchMedia("(display-mode: standalone)").matches);
    nav();
    window.addEventListener("hashchange", nav);
    window.addEventListener("online", connection);
    window.addEventListener("offline", connection);
    window.addEventListener("beforeinstallprompt", prompt);
    if (process.env.NODE_ENV === "production" && "serviceWorker" in navigator) {
      navigator.serviceWorker
        .register("/sw.js")
        .then(() => navigator.serviceWorker.ready)
        .then((reg) => {
          reg.active?.postMessage({
            type: "PRECACHE",
            urls: performance.getEntriesByType("resource").map((r) => r.name),
          });
        })
        .catch(() => {});
    }
    return () => {
      window.removeEventListener("saylo:locked", onLock);
      window.removeEventListener("hashchange", nav);
      window.removeEventListener("online", connection);
      window.removeEventListener("offline", connection);
      window.removeEventListener("beforeinstallprompt", prompt);
    };
  }, [fetchLib, notify]);
  const inClass = page.startsWith("lesson/");
  useEffect(() => {
    if (!page || locked) return;
    let current = true;
    if (!inClass) {
      back.current = page;
      setLesson(undefined);
    }
    // Load the latest progress before mounting the player, including after a rapid return.
    Promise.all([api<Catalog>("library"), inClass ? api<Lesson>(page) : undefined, load()])
      .then(([library, value]) => {
        if (!current) return;
        setCatalog(library);
        setLesson(value);
      })
      .catch((e) => {
        if (current) setFailure(!navigator.onLine ? "此内容还没有缓存，请联网后再打开。" : errorText(e));
      });
    return () => {
      current = false;
    };
  }, [page, inClass, load, locked]);
  useEffect(() => {
    if (!lib || locked || page !== "home") return;
    if (offline || !lib.connected) {
      setLoading(false);
      setIdeas([]);
      setDailyError("");
      return;
    }
    let timer: number | undefined;
    let disposed = false;
    let pending = false;
    async function update() {
      if (document.hidden || pending || disposed) return;
      clearTimeout(timer);
      pending = true;
      setLoading(true);
      setDailyError("");
      try {
        const result = await api<{ ideas: Idea[]; refreshAfterMs: number }>("daily");
        if (disposed) return;
        // The server supplies a duration so the device clock and time zone do not matter.
        if (result.refreshAfterMs > 0) setIdeas(result.ideas);
        timer = window.setTimeout(update, Math.max(1000, result.refreshAfterMs));
      } catch (e) {
        if (disposed) return;
        setIdeas([]);
        setDailyError(errorText(e));
      } finally {
        pending = false;
        if (!disposed) setLoading(false);
      }
    }
    void update();
    document.addEventListener("visibilitychange", update);
    return () => {
      disposed = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", update);
    };
  }, [lib?.connected, page, offline, retry, locked]);
  function navigate(id: string) {
    window.location.hash = "lesson/" + id;
  }
  function show(kind: "custom" | "settings") {
    setProblem("");
    setModal(kind);
  }
  async function generate(value: string) {
    if (!lib) return;
    if (busy.current) {
      notify("上一节课还在生成，完成后就可以继续创建。");
      return;
    }
    const prompt = value.trim();
    setDraft(prompt);
    setProblem("");
    if (norm(prompt).length < 2) {
      setProblem("请多写一点场景细节。");
      setModal("custom");
      return;
    }
    const existing = lib.lessons.find(
      (l) => norm(l.title) === norm(prompt) || norm(l.en) === norm(prompt),
    );
    if (existing) {
      setDraft("");
      navigate(existing.id);
      return;
    }
    if (!lib.connected || offline) {
      show("settings");
      setProblem(offline ? "请联网后再生成课程。" : "生成新课程需要连接 OpenRouter。");
      return;
    }
    busy.current = true;
    background.current = false;
    setModal("generating");
    try {
      const result = await api<{ lesson: Lesson; duplicate: boolean }>("generate", { prompt });
      setDraft("");
      if (background.current) await fetchLib();
      else {
        setModal("");
        navigate(result.lesson.id);
      }
      notify(result.duplicate ? "已打开场景库里的课程" : "新课程已加入场景库");
    } catch (e) {
      if (background.current) notify(errorText(e));
      else {
        setModal("custom");
        setProblem(errorText(e));
      }
    } finally {
      busy.current = false;
    }
  }
  function open(item: Idea) {
    if ("id" in item) {
      navigate(String(item.id));
      return;
    }
    void generate(item.title);
  }
  const props =
    lib && profile
      ? {
          lib,
          open,
          notify,
          save,
          edit,
          custom: () => show("custom"),
          study: {
            items: profile.study,
            lessons: lib.lessons,
            rate,
            connected: lib.connected && !offline,
          },
        }
      : null;
  if (locked) return <Unlock />;
  const current = lib?.progress.find((p) => p.id === lesson?.id);
  const starting =
    (!offline || current?.done) && current && lesson
      ? {
          ...current.run,
          line: Math.min(current.run.line, lesson.lines.length - 1),
          drill: Math.min(current.run.drill, lesson.drills.length - 1),
        }
      : initial();
  return (
    <MotionConfig reducedMotion="user">
      {offline && (
        <div className="offline">
          <WifiOff size={14} />
          离线浏览 · 仅可查看已缓存的课程和音频
        </div>
      )}
      {failure ? (
        <div className="load-state">
          <p>{failure}</p>
          <a
            href="#home"
            onClick={() => {
              if (!inClass) location.reload();
            }}
          >
            返回首页
          </a>
        </div>
      ) : !lib || !props || !page || (inClass && page !== "lesson/" + lesson?.id) ? (
        <div className="load-state">
          <Wave active />
        </div>
      ) : inClass && lesson ? (
        <WordProvider
          key={lesson.id}
          lessonId={lesson.id}
          connected={lib.connected && !offline}
          notify={notify}
          save={save}
          items={lib.study}
        >
          <Practice
            persist={persist}
            collect={collect}
            key={lesson.id + String(lib.offline)}
            lesson={lesson}
            starting={starting}
            lib={lib}
            notify={notify}
            save={save}
            offline={offline}
            leave={() => {
              location.hash = back.current;
            }}
            next={() => {
              const other = lib.lessons.filter(
                (l) =>
                  l.id !== lesson.id && !l.added && !lib.progress.some((p) => p.id === l.id && p.done),
              );
              navigate(
                (
                  other.find((l) => l.category === lesson.category) ||
                  other[0] ||
                  lib.lessons.find((l) => l.id !== lesson.id)!
                ).id,
              );
            }}
          />
        </WordProvider>
      ) : (
        <>
          <Header tab={page} lib={lib} settings={() => show("settings")} />
          <motion.main
            className="wrap hub"
            key={page}
            initial={{ opacity: 0.5, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.22 }}
          >
            {page === "library" ? (
              <LibraryView {...props} />
            ) : page === "me" ? (
              <Profile {...props} />
            ) : (
              <Home {...props} {...{ loading, dailyError, ideas, refresh, generate }} />
            )}
          </motion.main>
        </>
      )}
      {modal === "generating" && (
        <Modal title="正在生成场景课">
          <div className="creating">
            <Wave active />
            <h3>{draft}</h3>
            <p>正在编写双人对话、句型练习和实战任务…</p>
            <button
              className="textlink"
              onClick={() => {
                background.current = true;
                setModal("");
                notify("生成后会自动加入场景库。");
              }}
            >
              先去练别的场景
            </button>
          </div>
        </Modal>
      )}
      {modal === "custom" && (
        <Modal title="自定义场景" close={() => setModal("")}>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void generate(draft);
            }}
          >
            <p>写下想用英语完成的事。生成的课程会加入共享场景库，请勿输入个人信息。</p>
            <textarea
              autoFocus
              rows={4}
              placeholder="比如，打电话给房东商量提前退租…"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              maxLength={350}
            />
            {problem && <p className="error">{problem}</p>}
            <button className="primary wide" disabled={!draft.trim()}>
              <Sparkles size={18} />
              生成场景
            </button>
          </form>
        </Modal>
      )}
      {modal === "settings" && catalog && (
        <Settings
          catalog={catalog}
          close={() => setModal("")}
          offline={offline}
          error={problem}
          notify={notify}
          restore={async (data, cards) => {
            await restore(data, cards);
            setCatalog({ ...catalog, lessons: cards });
          }}
        >
          {!standalone && (
            <>
              <hr />
              <h3>添加到主屏幕</h3>
              <p>
                iPhone 上使用 Safari 打开，点「共享」→「添加到主屏幕」，启用「作为网页 App
                打开」。Android 上使用 Chrome 菜单中的「安装应用」或「添加到主屏幕」。
              </p>
              {install && (
                <button
                  className="primary sm"
                  onClick={() => {
                    install.prompt();
                    setInstall(undefined);
                  }}
                >
                  <Download size={17} />
                  安装 Saylo
                </button>
              )}
            </>
          )}
        </Settings>
      )}
      {toast && (
        <div className="toast" role="status">
          {toast}
        </div>
      )}
    </MotionConfig>
  );
}
