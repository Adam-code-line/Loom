/**
 * 扩展用到的最小 Chrome API 类型（不引 @types/chrome，避免为一个客户端拖入整套依赖）。
 * 只声明真正调用的成员；新增 API 时在这里补，保持"类型面 = 实际使用面"。
 */
declare namespace chrome {
  namespace runtime {
    interface InstalledDetails {
      reason: "install" | "update" | "chrome_update" | "shared_module_update";
      previousVersion?: string;
    }
    const onInstalled: { addListener(cb: (details: InstalledDetails) => void): void };
    const onStartup: { addListener(cb: () => void): void };
  }

  namespace contextMenus {
    type ContextType =
      | "all"
      | "page"
      | "frame"
      | "selection"
      | "link"
      | "editable"
      | "image"
      | "video"
      | "audio";
    interface CreateProperties {
      id?: string;
      title?: string;
      contexts?: ContextType[];
      visible?: boolean;
    }
    interface OnClickData {
      menuItemId: string | number;
      selectionText?: string;
      pageUrl?: string;
      frameUrl?: string;
    }
    interface Tab {
      id?: number;
      url?: string;
      title?: string;
    }
    const onClicked: {
      addListener(cb: (info: OnClickData, tab?: Tab) => void): void;
    };
    function create(properties: CreateProperties): void;
    function removeAll(callback?: () => void): void;
  }

  namespace storage {
    interface StorageArea {
      get(keys: string[]): Promise<Record<string, unknown>>;
      set(items: Record<string, unknown>): Promise<void>;
      remove(keys: string[]): Promise<void>;
    }
    const local: StorageArea;
  }

  namespace permissions {
    interface Permissions {
      origins?: string[];
    }
    function contains(permissions: Permissions): Promise<boolean>;
    function request(permissions: Permissions): Promise<boolean>;
  }

  namespace action {
    function setBadgeText(details: { text: string }): Promise<void>;
    function setBadgeBackgroundColor(details: { color: string }): Promise<void>;
  }

  namespace scripting {
    interface InjectionTarget {
      tabId: number;
    }
    interface InjectionResult {
      frameId: number;
      result?: unknown;
    }
    /** 与 activeTab 配合：只在用户点击扩展时对当前标签页临时注入经典脚本。 */
    function executeScript(injection: {
      target: InjectionTarget;
      files: string[];
    }): Promise<InjectionResult[]>;
  }
}
