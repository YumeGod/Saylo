import { useEffect, useState, type ReactNode } from "react";
import { ArrowDownToLine, ArrowUpFromLine, Check, Copy, LockKeyhole, LogOut } from "lucide-react";
import type { Card, Catalog } from "@/lib/model";
import { readProfile } from "@/lib/device";
import { api, errorText, Modal, Spinner, type Notify } from "./common";
import "./settings.css";

export function Unlock() {
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function submit() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await api("unlock", { password });
      location.reload();
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  }
  return (
    <main className="gate">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <h1 className="brand">
          <img width="40" height="40" src="/mark.svg" alt="" />
          Saylo
        </h1>
        <label htmlFor="access">
          <LockKeyhole size={16} />
          访问密码
        </label>
        <input
          id="access"
          type="password"
          required
          autoComplete="current-password"
          placeholder="请输入访问密码"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        <button className="primary wide" disabled={busy || !password}>
          {busy ? <Spinner /> : "进入 Saylo"}
        </button>
      </form>
    </main>
  );
}

type SettingsProps = {
  children: ReactNode;
  catalog: Catalog;
  offline: boolean;
  error: string;
  close: () => void;
  restore: (value: unknown, cards: Card[]) => Promise<void>;
  notify: Notify;
};
export function Settings({ children, catalog, offline, close, restore, notify, error }: SettingsProps) {
  const [mode, setMode] = useState<"设置" | "导出数据" | "导入数据">("设置");
  const [problem, fail] = useState(error);
  const [code, input] = useState("");
  const [busy, working] = useState(false);
  const [copied, confirmCopy] = useState(false);
  const [expires, setExpiry] = useState(0);
  const [remaining, setRemaining] = useState(0);
  useEffect(() => {
    if (!expires) return;
    const timer = window.setInterval(() => {
      const seconds = Math.max(0, Math.ceil((expires - performance.now()) / 1000));
      setRemaining(seconds);
      if (!seconds) window.clearInterval(timer);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [expires]);
  async function perform(action: () => Promise<void>) {
    if (busy) return;
    fail("");
    working(true);
    try {
      await action();
    } catch (e) {
      fail(errorText(e));
    } finally {
      working(false);
    }
  }
  function startExport() {
    setMode("导出数据");
    void perform(async () => {
      const data = await readProfile();
      if (!data.dates.length && !data.progress.length && !data.study.length)
        throw new Error("本机还没有学习数据。完成一次练习或收藏表达后再试。");
      const start = performance.now();
      const result = await api<{ code: string }>("export", { data });
      setExpiry(start + 600000);
      setRemaining(600);
      input(result.code);
      confirmCopy(false);
    });
  }
  function startImport() {
    void perform(async () => {
      // Fetch the latest public catalog first. A course might have been created
      // on the other device since this tab opened.
      const latest = await api<Catalog>("library");
      if (latest.offline) throw new Error("请联网后再导入。");
      const { data } = await api<{ data: unknown }>("import", { code });
      await restore(data, latest.lessons);
      close();
      notify("已将学习数据合并到本机");
    });
  }
  return (
    <Modal title={mode} close={busy ? undefined : close}>
      {mode === "设置" ? (
        <>
          <h3>学习数据</h3>
          <p>
            进度、对话、表达本和复习记录保存在此浏览器。导出时会上传到服务器，加密暂存 10
            分钟，供新设备凭分享码领取。
          </p>
          <div className="pair">
            <button className="secondary sm" disabled={busy || offline} onClick={startExport}>
              <ArrowUpFromLine size={17} />
              导出数据
            </button>
            <button
              className="secondary sm"
              disabled={busy || offline}
              onClick={() => {
                fail("");
                setMode("导入数据");
              }}
            >
              <ArrowDownToLine size={17} />
              导入数据
            </button>
          </div>
          {offline && <p>联网后可转移学习数据。</p>}
          <hr />
          <h3>
            OpenRouter{" "}
            <span className="online">
              {catalog.connected ? (
                <>
                  <Check size={15} />
                  已连接
                </>
              ) : (
                "未连接"
              )}
            </span>
          </h3>
          <p>
            AI 练习会将相关文本和录音发送给 OpenRouter 处理并按量计费。Saylo
            不保存麦克风录音。生成的课程对所有用户开放。
          </p>
          {!catalog.connected && <p>请在服务端配置 OpenRouter 密钥。</p>}
          {children}
          {catalog.protected && (
            <>
              <hr />
              <button
                className="textlink signout"
                disabled={busy || offline}
                onClick={() =>
                  perform(async () => {
                    await api("lock", {});
                    location.reload();
                  })
                }
              >
                <LogOut size={16} />
                退出访问
              </button>
            </>
          )}
        </>
      ) : mode === "导出数据" ? (
        <div className="transfer">
          {busy ? (
            <p>
              <Spinner /> 正在生成分享码…
            </p>
          ) : remaining ? (
            <>
              <p>在新设备打开 Saylo，进入「设置」→「导入数据」，输入以下六位分享码。</p>
              <output aria-label="分享码">{code}</output>
              <p>
                剩余 {Math.floor(remaining / 60)} 分 {String(remaining % 60).padStart(2, "0")} 秒 ·
                仅可领取一次
              </p>
              <button
                className="primary wide"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(code);
                    confirmCopy(true);
                  } catch {
                    fail("请长按分享码复制。");
                  }
                }}
              >
                {copied ? <Check size={18} /> : <Copy size={18} />}
                {copied ? "已复制" : "复制分享码"}
              </button>
              <p>服务器暂存加密数据，领取或到期后删除。请勿把分享码发给他人。</p>
            </>
          ) : (
            <>
              {code && <p>分享码已过期。</p>}
              <button className="textlink" onClick={startExport}>
                重新导出
              </button>
            </>
          )}
        </div>
      ) : (
        <form
          className="transfer"
          onSubmit={(e) => {
            e.preventDefault();
            startImport();
          }}
        >
          <p>输入原设备导出的六位分享码。两台设备的数据会合并，同一课程保留最近一次练习。</p>
          <input
            autoFocus
            aria-label="分享码"
            placeholder="000000"
            inputMode="numeric"
            autoComplete="off"
            value={code}
            onChange={(e) => input(e.target.value.replace(/\D/g, "").slice(0, 6))}
          />
          <button className="primary wide" disabled={busy || code.length !== 6}>
            {busy ? <Spinner /> : "确认导入"}
          </button>
        </form>
      )}
      {problem && (
        <p role="alert" className="error">
          {problem}
        </p>
      )}
    </Modal>
  );
}
