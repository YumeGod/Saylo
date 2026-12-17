import { useCallback, useEffect, useRef, useState } from "react";
import {
  collectItem,
  editItem,
  grade,
  merge,
  readProfile,
  record,
  toggleBookmark,
  unpack,
  writeProfile,
  type Profile,
} from "@/lib/device";
import { studyId, type Card, type Run, type StudyInput } from "@/lib/model";
import type { Notify } from "./common";

const storageError = "无法保存到本机，请检查浏览器的存储权限和剩余空间。";
export function useDevice(notify: Notify) {
  const [profile, setProfile] = useState<Profile>();
  const channel = useRef<BroadcastChannel | null>(null);
  const load = useCallback(async () => {
    try {
      const data = await readProfile();
      setProfile(data);
    } catch {
      throw new Error("无法读取本机学习数据，请允许浏览器使用网站存储后重试。");
    }
  }, []);
  useEffect(() => {
    if (typeof BroadcastChannel === "undefined") return;
    const tab = new BroadcastChannel("saylo:device");
    tab.onmessage = () => {
      void load().catch(() => notify(storageError));
    };
    channel.current = tab;
    return () => {
      channel.current = null;
      tab.close();
    };
  }, [load, notify]);
  const change = useCallback(async (fn: (p: Profile) => Profile) => {
    let next: Profile;
    try {
      next = await writeProfile(fn);
    } catch {
      throw new Error(storageError);
    }
    setProfile(next);
    channel.current?.postMessage("updated");
    return next;
  }, []);
  const persist = useCallback(
    (id: string, run: Run, count: number, reset = false) => {
      void change((p) => record(p, id, run, count, reset)).catch(() => notify(storageError));
    },
    [change, notify],
  );
  const collect = useCallback(
    (item: StudyInput) => {
      void change((p) => collectItem(p, item)).catch(() => notify(storageError));
    },
    [change, notify],
  );
  async function save(item: StudyInput) {
    try {
      const result = await change((p) => toggleBookmark(p, item));
      const current = result.study.find((v) => v.id === studyId(item));
      notify(
        current?.bookmarked ? "已收藏到表达本" : current ? "已取消收藏，保留 AI 推荐" : "已取消收藏",
      );
    } catch {
      notify(storageError);
    }
  }
  async function edit(id: string, action: "pause" | "resume" | "remove") {
    try {
      await change((p) => editItem(p, id, action));
      notify({ pause: "已设为仅收藏", resume: "已恢复复习", remove: "已从表达本移除" }[action]);
    } catch {
      notify(storageError);
    }
  }
  async function restore(value: unknown, cards: Card[]) {
    const packet = unpack(value, cards);
    await change((p) => merge(p, packet));
  }
  return {
    profile,
    load,
    persist,
    collect,
    save,
    edit,
    restore,
    rate: (id: string, known: boolean) => change((p) => grade(p, id, known)),
  };
}
