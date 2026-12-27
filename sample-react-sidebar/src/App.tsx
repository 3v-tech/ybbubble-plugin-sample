import { useCallback, useEffect, useMemo, useState } from "react";
import { getHost, type HostContext } from "./host";
import {
  describeError,
  EMPTY_STATE,
  isDirty,
  NOTE_MAX_LENGTH,
  normalizeNoteState,
  STATE_KEY,
  type NoteState,
} from "./state";

type Phase = "loading" | "ready" | "no-host" | "load-error";
type Tone = "info" | "success" | "error";

interface Status {
  tone: Tone;
  text: string;
}

const t = {
  title: "侧栏便签",
  eyebrow: "YBBubble 官方样例 · React + Vite + TypeScript",
  noteLabel: "便签内容",
  placeholder: "例如：今晚 20:00 集合，记得带补给。",
  hint: "便签与偏好保存在当前账号的插件数据（host.kv）中；切换账号或未登录时是独立命名空间。",
  save: "保存便签",
  saving: "保存中…",
  clear: "清空便签",
  retry: "重试读取",
  compactTitle: "紧凑模式",
  compactHint: "缩小间距与字号，适合窄侧栏。",
  footer: "仅使用 host.getContext 与 host.kv；不调用平台数据、不直连网络、不使用浏览器本地存储。",
} as const;

function BrandIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" focusable="false">
      <path
        d="M5 3.5h14A1.5 1.5 0 0 1 20.5 5v10.4L15.4 20.5H5A1.5 1.5 0 0 1 3.5 19V5A1.5 1.5 0 0 1 5 3.5Z"
        fill="url(#brand-note)"
      />
      <path d="M20.5 15.4H17a1.5 1.5 0 0 0-1.5 1.5v3.6l5-5.1Z" fill="#fff" fillOpacity="0.38" />
      <rect x="7" y="8" width="10" height="1.6" rx="0.8" fill="#fff" />
      <rect x="7" y="11.4" width="7.6" height="1.6" rx="0.8" fill="#fff" fillOpacity="0.78" />
      <rect x="7" y="14.8" width="5" height="1.6" rx="0.8" fill="#fff" fillOpacity="0.55" />
      <defs>
        <linearGradient id="brand-note" x1="3" y1="3" x2="21" y2="21" gradientUnits="userSpaceOnUse">
          <stop stopColor="#4F8DFF" />
          <stop offset="1" stopColor="#7B5CFF" />
        </linearGradient>
      </defs>
    </svg>
  );
}

export default function App() {
  const host = useMemo(() => getHost(), []);
  const [reloadKey, setReloadKey] = useState(0);
  const [phase, setPhase] = useState<Phase>(() => (host ? "loading" : "no-host"));
  const [context, setContext] = useState<HostContext | null>(null);
  const [draft, setDraft] = useState<NoteState>(EMPTY_STATE);
  const [saved, setSaved] = useState<NoteState>(EMPTY_STATE);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<Status | null>(null);

  useEffect(() => {
    let cancelled = false;
    const kv = host?.kv;

    if (!host) {
      setPhase("no-host");
      return;
    }
    if (!kv || typeof kv.get !== "function" || typeof kv.set !== "function") {
      setPhase("no-host");
      setStatus({
        tone: "error",
        text: "当前客户端未提供插件存储接口（host.kv），暂时无法读取或保存便签。",
      });
      return;
    }

    setPhase("loading");
    setStatus(null);
    void (async () => {
      try {
        const [ctx, raw] = await Promise.all([
          typeof host.getContext === "function" ? host.getContext() : Promise.resolve(null),
          kv.get(STATE_KEY),
        ]);
        if (cancelled) return;
        const loaded = normalizeNoteState(raw);
        setContext(ctx);
        setDraft(loaded);
        setSaved(loaded);
        setPhase("ready");
      } catch (error) {
        if (cancelled) return;
        setPhase("load-error");
        setStatus({ tone: "error", text: `读取便签失败：${describeError(error)}` });
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [host, reloadKey]);

  const locked = phase === "loading" || phase === "load-error";
  const kvAvailable = !!host?.kv && typeof host.kv.get === "function" && typeof host.kv.set === "function";
  const dirty = phase === "ready" && isDirty(draft, saved);
  const canSave = phase === "ready" && kvAvailable && dirty && !saving;

  const editDraft = (patch: Partial<NoteState>) => {
    setDraft((current) => ({ ...current, ...patch }));
    setStatus(null);
  };

  const onSave = useCallback(async () => {
    const kv = host?.kv;
    if (phase !== "ready" || !kv || typeof kv.set !== "function" || saving || !isDirty(draft, saved)) {
      return;
    }
    setSaving(true);
    setStatus({ tone: "info", text: "正在保存便签…" });
    try {
      const payload: NoteState = { note: draft.note, compact: draft.compact };
      await kv.set(STATE_KEY, payload);
      setSaved(payload);
      setStatus({ tone: "success", text: "已保存。便签只写入当前账号的 host.kv。" });
    } catch (error) {
      setStatus({ tone: "error", text: `保存失败：${describeError(error)}` });
    } finally {
      setSaving(false);
    }
  }, [draft, host, phase, saved, saving]);

  const onClear = () => {
    setDraft((current) => ({ ...current, note: "" }));
    setStatus({ tone: "info", text: "已清空输入；点击「保存便签」后才会写入 host.kv。" });
  };

  let statusText: string;
  let statusTone: Tone;
  if (status) {
    statusText = status.text;
    statusTone = status.tone;
  } else if (phase === "loading") {
    statusText = "正在读取便签…";
    statusTone = "info";
  } else if (phase === "no-host") {
    statusText = "未检测到插件宿主：请在 YBBubble 客户端中打开此页面。";
    statusTone = "error";
  } else if (phase === "load-error") {
    statusText = "读取失败，请点击「重试读取」。";
    statusTone = "error";
  } else if (dirty) {
    statusText = "有未保存的修改。";
    statusTone = "info";
  } else if (saved.note.length === 0) {
    statusText = "还没有便签；写点什么，再点击「保存便签」。";
    statusTone = "info";
  } else {
    statusText = "已保存。";
    statusTone = "success";
  }

  return (
    <div className={`app${draft.compact ? " app--compact" : ""}`} data-phase={phase}>
      <header className="hero">
        <span className="hero-mark">
          <BrandIcon />
        </span>
        <div className="hero-text">
          <p className="eyebrow">{t.eyebrow}</p>
          <h1>{t.title}</h1>
        </div>
      </header>

      <div className="context-row" aria-label="当前宿主上下文">
        <span className="chip">驻留区 {context?.surface ?? "—"}</span>
        <span className="chip">实例 {context?.instanceId ?? "—"}</span>
        {context && <span className="chip chip--muted">v{context.version}</span>}
      </div>

      <main className="card">
        <div className="field-head">
          <label htmlFor="note">{t.noteLabel}</label>
          <span className="count" aria-hidden="true">
            {draft.note.length}/{NOTE_MAX_LENGTH}
          </span>
        </div>
        <textarea
          id="note"
          className="editor"
          rows={draft.compact ? 5 : 8}
          maxLength={NOTE_MAX_LENGTH}
          value={draft.note}
          placeholder={t.placeholder}
          disabled={locked}
          aria-describedby="note-hint"
          onChange={(event) => editDraft({ note: event.target.value })}
        />
        <p id="note-hint" className="hint">
          {t.hint}
        </p>

        <label className="switch-row" htmlFor="compact">
          <input
            id="compact"
            type="checkbox"
            checked={draft.compact}
            disabled={locked}
            onChange={(event) => editDraft({ compact: event.target.checked })}
          />
          <span className="switch-text">
            <strong>{t.compactTitle}</strong>
            <small>{t.compactHint}</small>
          </span>
        </label>

        <div className="actions">
          <button
            type="button"
            className="btn btn--primary"
            onClick={() => void onSave()}
            disabled={!canSave}
          >
            {saving ? t.saving : t.save}
          </button>
          <button
            type="button"
            className="btn"
            onClick={onClear}
            disabled={locked || draft.note.length === 0}
          >
            {t.clear}
          </button>
          {phase === "load-error" && (
            <button type="button" className="btn" onClick={() => setReloadKey((n) => n + 1)}>
              {t.retry}
            </button>
          )}
        </div>

        <p className={`status status--${statusTone}`} role="status" aria-live="polite">
          {statusText}
        </p>
      </main>

      <footer className="footer">
        <p>{t.footer}</p>
      </footer>
    </div>
  );
}
