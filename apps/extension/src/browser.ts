export interface BrowserTab {
  id?: number;
  title?: string;
  url?: string;
  pendingUrl?: string;
  status?: string;
}

export interface BrowserStorageArea {
  get(keys?: string | string[] | Record<string, unknown> | null): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string | string[]): Promise<void>;
}

export interface BrowserRuntimeMessageSender {
  tab?: BrowserTab;
  url?: string;
}

interface BrowserEvent<TListener> {
  addListener(listener: TListener): void;
}

export type BrowserMessageListener = (
  message: unknown,
  sender: BrowserRuntimeMessageSender,
  sendResponse: (response?: unknown) => void,
) => boolean | void;

export interface BrowserRuntime {
  getURL(path: string): string;
  getManifest(): { version?: string };
  sendMessage<TResponse = unknown>(message: unknown): Promise<TResponse>;
  onMessage: BrowserEvent<BrowserMessageListener>;
  onInstalled: BrowserEvent<() => void>;
  onStartup: BrowserEvent<() => void>;
}

export interface BrowserTabs {
  query(queryInfo: { active?: boolean; currentWindow?: boolean }): Promise<BrowserTab[]>;
  create(options: { url: string; active: boolean }): Promise<BrowserTab>;
  update(tabId: number, options: { url: string }): Promise<BrowserTab | undefined>;
  remove(tabId: number): Promise<void>;
  sendMessage<TResponse = unknown>(
    tabId: number, message: unknown, options?: { frameId: number },
  ): Promise<TResponse>;
}

interface BrowserAlarm {
  name: string;
}

export interface BrowserScripting {
  executeScript<TResult, TArgs extends unknown[] = []>(options: {
    target: { tabId: number };
    func: (...args: TArgs) => TResult;
    args?: TArgs;
  }): Promise<Array<{ result?: TResult }>>;
}

export interface BrowserApi {
  alarms: {
    get(name: string): Promise<BrowserAlarm | undefined>;
    create(name: string, options: { periodInMinutes: number }): void | Promise<void>;
    onAlarm: BrowserEvent<(alarm: BrowserAlarm) => void>;
  };
  runtime: BrowserRuntime;
  scripting: BrowserScripting;
  storage: {
    local: BrowserStorageArea;
    session: BrowserStorageArea;
  };
  tabs: BrowserTabs;
}

declare global {
  const chrome: BrowserApi;
}

export function getBrowserApi(): BrowserApi {
  return chrome;
}
