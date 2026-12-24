/**
 * Zero-runtime TypeScript declarations aligned with official T3 @t3tools/plugin-sdk
 * (apiVersion: 1) plus the three targeted extensions provided by t3-code-plugin.
 */

export interface PluginConfigField {
  readonly key: string;
  readonly type: "boolean" | "string" | "number";
  readonly label?: string;
  readonly description?: string;
  readonly default?: boolean | string | number;
}

export interface PluginManifest {
  readonly id: string;
  readonly apiVersion: 1;
  readonly name: string;
  readonly version: string;
  readonly description?: string;
  readonly iconUrl?: string;
  readonly sourceUrl?: string;
  readonly entries?: {
    readonly web?: string;
    readonly server?: string;
    readonly mobile?: string;
    readonly desktop?: string;
  };
  readonly permissions?: readonly string[];
  readonly configSchema?: readonly PluginConfigField[];
}

export interface ScopedThreadRef {
  readonly environmentId: string;
  readonly threadId: string;
}

export interface PluginThreadActivity {
  readonly working?: boolean;
  readonly onlyWorking?: boolean;
  readonly label?: string;
  readonly startedAt?: string | null;
  readonly runningCount?: number;
  readonly unseenCount?: number;
  readonly badgeLabel?: string;
}

export interface DeviceHubAccess {
  readonly httpBase: string;
  readonly wsBase: string;
  readonly query: Record<string, string>;
  readonly credentials: boolean;
}

export interface PluginPanelRegistration {
  readonly id: string;
  readonly title: string;
  readonly description?: string;
  readonly shortcut?: string;
  readonly icon?: string | ((props: { className?: string }) => unknown);
  readonly available?: (context: { readonly threadRef: ScopedThreadRef }) => boolean;
  readonly quickActionInSubagents?: boolean;
  readonly component: (props: {
    readonly threadRef: ScopedThreadRef;
    readonly workspaceRoot?: string;
  }) => unknown;
}

export interface WebPluginHost {
  readonly React: typeof import("react");
  readonly environmentId: string;
  readonly manifest: PluginManifest;
  readonly config: Record<string, unknown>;
  style(css: string): void;
  onDispose(fn: () => void): void;
  readonly toast: {
    success(title: string, description?: string): void;
    error(title: string, description?: string): void;
    info(title: string, description?: string): void;
  };
  readonly panels: {
    register(panels: readonly PluginPanelRegistration[]): void;
    open(
      threadRef: ScopedThreadRef,
      panelId: string,
      options?: { readonly proactiveKey?: string; readonly activateExisting?: boolean },
    ): void;
    close(threadRef: ScopedThreadRef, panelId: string): void;
  };
  readonly markdown: {
    allowProtocols(protocols: readonly string[]): void;
    registerLinkHandler(
      handler: (context: {
        readonly href: string;
        readonly text: string;
        readonly threadRef: ScopedThreadRef | null;
      }) => { readonly label?: string; readonly onClick: () => void } | null | undefined,
    ): () => void;
  };
  readonly threads: {
    registerActivityResolver(
      resolver: (thread: Record<string, unknown>) => PluginThreadActivity | null | undefined,
    ): () => void;
    notifyActivityChanged(): void;
    getAllShells(): readonly Record<string, unknown>[];
    subscribeShells(listener: (shells: readonly Record<string, unknown>[]) => void): () => void;
    getLastVisitedAt(threadRef: ScopedThreadRef): string | null;
    unsettle(threadRef: ScopedThreadRef): Promise<boolean>;
  };
  readonly rightPanel: {
    openThread(parentThreadRef: ScopedThreadRef, childThreadId: string): void;
    openFile(threadRef: ScopedThreadRef, relativePath: string, revealLine?: number): void;
    focusMainComposer(): void;
  };
  readonly modules: {
    ids(): readonly string[];
    load<T = Record<string, unknown>>(id: string): Promise<T>;
  };
  readonly http: {
    resolveAccess(environmentId: string, refresh?: boolean): Promise<DeviceHubAccess | null>;
    buildUrl(access: DeviceHubAccess, subPath: string): string;
    fetch(environmentId: string, subPath: string, init?: RequestInit): Promise<Response>;
  };
  invoke(
    method: string,
    input?: unknown,
    options?: { readonly environmentId?: string },
  ): Promise<unknown>;
}

export interface PluginHttpRequestContext {
  readonly method: string;
  readonly url: URL;
  readonly pathname: string;
  readonly subPath: string;
  readonly query: Record<string, string>;
  readonly headers: Record<string, string | undefined>;
  readonly wsTicket: string | null;
  readBody(): Promise<Uint8Array>;
  readJson(): Promise<unknown>;
}

export interface PluginThreadContext {
  readonly threadId: string;
  readonly coordinatorThreadId: string;
  readonly isSubagent: boolean;
  readonly thread: {
    readonly id: string;
    readonly title: string | null;
    readonly providerInstanceId: string | null;
    readonly lineage: unknown;
  };
  readonly subagents: readonly {
    readonly title: string | null;
    readonly childThreadId: string | null;
    readonly driver: string;
    readonly origin: string;
  }[];
  readonly antigravity: {
    readonly rootSessionId: string;
    readonly profileRoot: string;
    readonly appDataDir: string;
    readonly sidecarEntryPath: string | null;
  } | null;
}

export interface ServerPluginHost {
  readonly id: string;
  readonly manifest: PluginManifest;
  readonly stateDir: string;
  readonly pluginDir: string;
  readonly config: Record<string, unknown>;
  onDispose(fn: () => void | Promise<void>): void;
  readonly commands: {
    register(
      name: string,
      handler:
        | ((input: unknown) => unknown)
        | { readonly run: (input: unknown) => unknown },
    ): void;
  };
  readonly http: {
    register(
      method: string,
      path: string,
      handler: (ctx: PluginHttpRequestContext) => unknown,
    ): void;
  };
  readonly services: {
    resolveThreadContext(threadId: string): Promise<PluginThreadContext | null>;
    getThread(threadId: string): Promise<PluginThreadContext["thread"] | null>;
    getStateDir(): string;
  };
}

export interface WebPluginDefinition {
  activate(host: WebPluginHost): void | (() => void) | Promise<void | (() => void)>;
}

export interface ServerPluginDefinition {
  activate(host: ServerPluginHost): void | (() => void | Promise<void>) | Promise<void | (() => void | Promise<void>)>;
}
