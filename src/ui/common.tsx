import { useEffect, useRef, type ReactNode } from "react";
import { LoaderCircle, X } from "lucide-react";
import type { Idea } from "@/lib/model";

export async function api<T>(path: string, body?: unknown): Promise<T> {
  const blob = body instanceof Blob;
  const response = await fetch(
    "/api/" + path,
    body === undefined
      ? {}
      : {
          method: "POST",
          headers: { "Content-Type": blob ? "audio/wav" : "application/json" },
          body: blob ? body : JSON.stringify(body),
        },
  ).catch(() => {
    throw new Error("暂时无法连接服务，请检查网络后重试。");
  });
  const value = await response.json().catch(() => ({ error: "未能获取内容，请重试。" }));
  if (value.locked && path !== "unlock") window.dispatchEvent(new Event("saylo:locked"));
  if (!response.ok || value.error) throw new Error(value.error || "请求失败，请重试。");
  return value;
}

export function Spinner() {
  return <LoaderCircle className="spin" size={19} aria-label="加载中" />;
}
export const errorText = (err: unknown) => (err instanceof Error ? err.message : "暂时不可用，请重试。");
export type Notify = (message: string) => void;
export function Modal({
  children,
  close,
  title,
}: {
  children: ReactNode;
  title: string;
  close?: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  return (
    <dialog
      aria-label={title}
      ref={dialog}
      onCancel={(e) => {
        e.preventDefault();
        close?.();
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) close?.();
      }}
    >
      <div className="modal-in">
        <div className="flex items-center justify-between gap-4">
          <h2>{title}</h2>
          {close && (
            <button className="icon" aria-label="关闭" onClick={close}>
              <X />
            </button>
          )}
        </div>
        {children}
      </div>
    </dialog>
  );
}
export function Wave({ active = false }: { active?: boolean }) {
  return (
    <span className={"wave" + (active ? " active" : "")} aria-hidden>
      {[8, 16, 22, 12, 25, 33, 19, 10, 16, 26, 11, 6, 17, 22, 13, 9, 23, 30, 20, 14, 8, 12, 7, 4].map(
        (h, i) => (
          <i key={i} style={{ height: h, animationDelay: (i % 7) * -0.18 + "s" }} />
        ),
      )}
    </span>
  );
}
const defaults = {
  transit: 0,
  shopping: 10,
  travel: 2,
  social: 3,
  home: 4,
  food: 5,
  campus: 6,
  work: 7,
  health: 8,
  errands: 9,
};
function artIndex(s: Idea) {
  const t = s.title;
  if (/药剂|药房|过敏药|买药/.test(t)) return 12;
  if (/健身|锻炼/.test(t)) return 13;
  if (/机油|修车|加油|汽车|洗车/.test(t)) return 14;
  if (/面包|烘焙|糕点|贝果/.test(t)) return 15;
  if (/校内|图书馆|教授|选课|作业/.test(t)) return 16;
  if (/室友|房东|续租|家具|房间|退房检查/.test(t)) return 17;
  if (/酒店|行李寄存|客房|宾馆/.test(t)) return 18;
  if (/汉堡|三明治|漏单|快餐/.test(t)) return 19;
  if (/巴士|公交|地铁|车站|换乘/.test(t)) return 20;
  if (/耳机|音乐/.test(t)) return 21;
  if (/生日|庆祝|派对/.test(t)) return 22;
  if (/银行|信用卡|借记卡|开户/.test(t)) return 23;
  if (/超市|菜场|买菜|杂货|水果/.test(t)) return 1;
  if (/徒步|公园|观光|海边/.test(t)) return 11;
  return defaults[s.category];
}
export function Art({ item }: { item: Idea }) {
  const n = artIndex(item);
  return (
    <span
      className="art"
      aria-hidden
      style={{
        backgroundImage: n >= 12 ? "url(/more.webp)" : "url(/places.webp)",
        backgroundPosition: (n % 3) * 50 + "% " + (Math.floor((n % 12) / 3) * 100) / 3 + "%",
      }}
    />
  );
}
