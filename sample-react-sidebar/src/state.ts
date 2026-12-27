/** 便签数据模型与纯函数（不依赖 React / DOM，便于单独测试）。 */

export const STATE_KEY = "note.state.v1";
export const NOTE_MAX_LENGTH = 500;

export interface NoteState {
  note: string;
  compact: boolean;
}

export const EMPTY_STATE: NoteState = { note: "", compact: false };

/** 把 host.kv 读到的任意 JSON 归一化为安全的便签状态；损坏/缺失数据回退默认值。 */
export function normalizeNoteState(raw: unknown): NoteState {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { ...EMPTY_STATE };
  }
  const record = raw as Record<string, unknown>;
  const note = typeof record.note === "string" ? record.note.slice(0, NOTE_MAX_LENGTH) : "";
  const compact = record.compact === true;
  return { note, compact };
}

/** 草稿与已保存状态是否不同（决定「保存便签」是否可用）。 */
export function isDirty(current: NoteState, saved: NoteState): boolean {
  return current.note !== saved.note || current.compact !== saved.compact;
}

const ERROR_MESSAGES: Record<string, string> = {
  STORAGE_ERROR: "插件存储暂时不可用，请稍后重试。",
  NOT_IMPLEMENTED: "当前客户端版本不支持该操作，请升级客户端后重试。",
  INVALID_ARGUMENT: "参数不合法，请调整后重试。",
  CAPABILITY_NOT_DECLARED: "宿主未授权该能力，请重新安装插件并确认权限。",
};

/** 把宿主桥错误转成用户能看懂的短文案（只展示受控的错误码，不渲染原始错误对象）。 */
export function describeError(error: unknown): string {
  let code = "";
  if (typeof error === "object" && error !== null) {
    const maybe = error as { code?: unknown };
    if (typeof maybe.code === "string") code = maybe.code;
  }
  if (code && ERROR_MESSAGES[code]) return `${ERROR_MESSAGES[code]}（${code}）`;
  if (code) return `操作失败，请稍后重试。（${code}）`;
  return "操作失败，请稍后重试。";
}
