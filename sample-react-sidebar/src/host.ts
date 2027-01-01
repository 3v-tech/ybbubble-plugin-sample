/**
 * Host Bridge 的最小 TypeScript 类型声明与获取入口。
 *
 * 平台目前不提供 npm 类型包；这里只声明本样例实际用到的 API，
 * 字段与语义以文档「Host Bridge API（window.ybbubbleHost）」为准：
 *   - getContext(): 宿主上下文 { pluginId, version, surface, instanceId, surfaceId? }
 *   - kv.get(key) / kv.set(key, value): 按「插件 + 当前账号」隔离的键值存储
 *
 * 普通浏览器里没有 window.ybbubbleHost，因此返回值可能是 undefined；
 * 调用方必须先判断宿主是否存在，再禁用依赖宿主的功能。
 */

export interface HostContext {
  pluginId: string;
  version: string;
  surface: string;
  instanceId: string;
  /** 当前 surface 的声明 id（新版客户端返回；旧客户端或未指定时为 null/缺省）。 */
  surfaceId?: string | null;
}

export interface HostKv {
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown): Promise<null>;
}

export interface YbbubbleHost {
  getContext(): Promise<HostContext>;
  readonly kv?: HostKv;
}

export function getHost(): YbbubbleHost | undefined {
  return (window as unknown as { ybbubbleHost?: YbbubbleHost }).ybbubbleHost;
}
