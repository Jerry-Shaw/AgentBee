import { createStore } from 'zustand/vanilla';
import type {
  ClientPluginAct,
  ClientPluginRequest,
  PluginItem,
  PluginKind,
  PluginStatus,
  PluginToolItem,
  ServerMessage,
} from '../protocol/types';
import { normalizeServerError } from '../protocol/normalizers';
import { getMessages } from './i18n';
import { makeId } from './sessionStore';
import { pushToast } from './toastStore';
import {
  createPreviewPlugins,
  PREVIEW_DEFAULT_CONFIGS,
  PREVIEW_SKILL_DOCS,
} from './pluginPreviewData';
import type { SettingStatusTone } from './chatController';

const DEFAULT_PROBE_TIMEOUT_MS = 1800;
const REQUEST_TIMEOUT_MS = 12_000;

export type PluginStoreMode = 'idle' | 'live' | 'preview';

export interface PluginConfigDraft {
  json: string;
  error: string;
  readError: string;
  /** 当前连接已成功读取配置，或当前处于已加载的本地预览。 */
  loaded: boolean;
  loading: boolean;
  saving: boolean;
  status: string;
  statusTone: SettingStatusTone;
}

export interface PluginDocState {
  content: string;
  loaded: boolean;
  loading: boolean;
  error: string;
}

export interface PluginStoreState {
  mode: PluginStoreMode;
  plugins: PluginItem[];
  loading: boolean;
  error: string;
  selectedPluginId: string | null;
  togglingIds: string[];
  configDrafts: Record<string, PluginConfigDraft>;
  docs: Record<string, PluginDocState>;
}

type PluginPayload = Omit<ClientPluginRequest['content'], 'act'>;
type PluginAction = Exclude<ClientPluginAct, 'list'>;
type ConfigReadAction = 'getConfig' | 'getDefaultConfig';
type ConfigAction = ConfigReadAction | 'saveConfig';

interface PendingList {
  requestId: string;
  timer: number | null;
}

interface PendingAction {
  act: PluginAction;
  pluginId: string;
  enabled?: boolean;
  timer: number;
}

export interface PluginTransport {
  canSend: () => boolean;
  sendPluginAct: (act: ClientPluginAct, payload?: PluginPayload) => boolean;
}

export interface PluginStoreOptions {
  transport: PluginTransport;
  probeTimeoutMs?: number;
}

export function createPluginStore({ transport, probeTimeoutMs = DEFAULT_PROBE_TIMEOUT_MS }: PluginStoreOptions) {
  const store = createStore<PluginStoreState>(() => ({
    mode: 'idle',
    plugins: createPreviewPlugins(),
    loading: false,
    error: '',
    selectedPluginId: null,
    togglingIds: [],
    configDrafts: {},
    docs: {},
  }));

  const st = () => store.getState();
  const t = getMessages;
  const patch = (next: Partial<PluginStoreState>) => store.setState(next);

  let listRequested = false;
  let listAttempts = 0;
  let pendingList: PendingList | null = null;
  const pendingActions = new Map<string, PendingAction>();
  const previewConfigs = new Map<string, Record<string, unknown>>();

  function removePendingList() {
    if (pendingList?.timer != null) window.clearTimeout(pendingList.timer);
    pendingList = null;
  }

  function removePendingAction(requestId: string) {
    const action = pendingActions.get(requestId);
    if (!action) return;
    window.clearTimeout(action.timer);
    pendingActions.delete(requestId);
  }

  function findPlugin(id: string) {
    return st().plugins.find((item) => item.id === id);
  }

  function patchPlugin(id: string, next: Partial<PluginItem>) {
    patch({ plugins: st().plugins.map((plugin) => plugin.id === id ? { ...plugin, ...next } : plugin) });
  }

  function patchConfigDraft(id: string, next: Partial<PluginConfigDraft>) {
    const current = st().configDrafts[id] ?? emptyConfigDraft();
    patch({ configDrafts: { ...st().configDrafts, [id]: { ...current, ...next } } });
  }

  function patchDoc(id: string, next: Partial<PluginDocState>) {
    const current = st().docs[id] ?? { content: '', loaded: false, loading: false, error: '' };
    patch({ docs: { ...st().docs, [id]: { ...current, ...next } } });
  }

  function removeToggling(id: string) {
    patch({ togglingIds: st().togglingIds.filter((item) => item !== id) });
  }

  function finishListWithError(error: string) {
    patch({ mode: st().mode === 'live' ? 'live' : 'preview', loading: false, error });
  }

  /** 首次访问按需发起探测，后续每次重连自动探测。 */
  function requestList(force = false): boolean {
    listRequested = true;
    if (st().loading || (!force && listAttempts > 0)) return false;

    if (!transport.canSend()) {
      if (st().mode === 'live') onDisconnected();
      else finishListWithError('');
      return false;
    }

    const requestId = makeId();
    if (!transport.sendPluginAct('list', { requestId })) {
      finishListWithError(st().mode === 'live' ? t().pluginSendFailed : '');
      return false;
    }

    removePendingList();
    listAttempts += 1;
    const live = st().mode === 'live';
    pendingList = {
      requestId,
      timer: window.setTimeout(() => {
        if (pendingList?.requestId !== requestId) return;
        // 探测超时后仍允许这笔请求的迟到回包提升为实时模式。
        pendingList.timer = null;
        finishListWithError(live ? t().pluginLoadTimeout : '');
      }, live ? REQUEST_TIMEOUT_MS : probeTimeoutMs),
    };
    patch({ loading: true, error: '' });
    return true;
  }

  function requestAction(
    act: PluginAction,
    plugin: PluginItem,
    payload: Pick<PluginPayload, 'enabled' | 'data'>,
    onTimeout: () => void,
  ): boolean {
    if (!transport.canSend()) return false;

    const requestId = makeId();
    const sent = transport.sendPluginAct(act, {
      id: plugin.id,
      name: plugin.name,
      kind: plugin.kind,
      ...payload,
      requestId,
    });
    if (!sent) return false;

    pendingActions.set(requestId, {
      act,
      pluginId: plugin.id,
      enabled: payload.enabled,
      timer: window.setTimeout(() => {
        pendingActions.delete(requestId);
        onTimeout();
      }, REQUEST_TIMEOUT_MS),
    });
    return true;
  }

  function loadSelectedDetails() {
    const selectedId = st().selectedPluginId;
    const plugin = selectedId ? findPlugin(selectedId) : undefined;
    if (!plugin) return;
    // 有状态记录即已尝试读取，失败或成功返回空文档时等待用户显式重试。
    if (plugin.configFile && !Object.hasOwn(st().configDrafts, plugin.id)) requestConfig(plugin.id);
    if (plugin.hasDoc && !Object.hasOwn(st().docs, plugin.id)) requestDoc(plugin.id);
  }

  function selectPlugin(id: string | null) {
    patch({ selectedPluginId: id && findPlugin(id) ? id : null });
    loadSelectedDetails();
  }

  function closePluginDetail() {
    patch({ selectedPluginId: null });
  }

  function togglePlugin(id: string, enabled: boolean): boolean {
    const plugin = findPlugin(id);
    if (!plugin || plugin.toggleable === false || st().togglingIds.includes(id)) return false;

    if (st().mode !== 'live') {
      patchPlugin(id, { enabled, status: computeStatus(plugin, enabled) });
      pushToast(t().pluginPreviewMutationHint, 'info');
      return true;
    }

    const sent = requestAction('toggle', plugin, { enabled }, () => {
      removeToggling(id);
      pushToast(t().pluginToggleTimeout, 'error');
    });
    if (!sent) {
      pushToast(t().pluginSendFailed, 'error');
      return false;
    }

    patch({ togglingIds: [...st().togglingIds, id], error: '' });
    return true;
  }

  function failConfig(id: string, act: ConfigAction, error: string) {
    if (act === 'getConfig') {
      patchConfigDraft(id, { loaded: false, loading: false, readError: error, status: '' });
    } else {
      patchConfigDraft(id, { loading: false, saving: false, status: error, statusTone: 'error' });
    }
  }

  function requestConfig(id: string, act: ConfigReadAction = 'getConfig'): boolean {
    const plugin = findPlugin(id);
    const draft = st().configDrafts[id];
    if (!plugin?.configFile || draft?.loading || draft?.saving) return false;
    const defaults = act === 'getDefaultConfig';

    if (st().mode !== 'live') {
      const config = (!defaults && previewConfigs.get(id)) || PREVIEW_DEFAULT_CONFIGS[id] || {};
      patchConfigDraft(id, {
        json: stringifyJson(config),
        error: '',
        readError: '',
        loaded: true,
        status: defaults ? t().defaultConfigLoaded : t().pluginPreviewConfigLoaded,
        statusTone: defaults ? 'success' : 'warning',
      });
      return true;
    }

    const sent = requestAction(act, plugin, {}, () => failConfig(id, act, t().pluginConfigTimeout));
    if (!sent) {
      failConfig(id, act, t().pluginSendFailed);
      return false;
    }
    patchConfigDraft(id, {
      ...(defaults ? {} : { readError: '', loaded: false, error: '' }),
      loading: true,
      status: `${t().settingRequestSent}: ${act}`,
      statusTone: 'warning',
    });
    return true;
  }

  function requestDefaultConfig(id: string): boolean {
    return requestConfig(id, 'getDefaultConfig');
  }

  function updateConfigJson(id: string, value: string) {
    const draft = st().configDrafts[id];
    if (!draft?.loaded || draft.loading || draft.saving) return;
    let error = '';
    try {
      if (!isRecord(JSON.parse(value))) error = t().configJsonObjectError;
    } catch (err) {
      error = err instanceof Error ? err.message : t().configJsonParseError;
    }
    patchConfigDraft(id, { json: value, error });
  }

  function saveConfig(id: string): boolean {
    const plugin = findPlugin(id);
    const draft = st().configDrafts[id];
    if (!plugin?.configFile || !draft?.loaded || draft.loading || draft.saving || draft.error) return false;
    const config = parseConfigObject(draft.json);
    if (!config) return false;

    if (st().mode !== 'live') {
      previewConfigs.set(id, config);
      const configConfigured = isPreviewConfigReady(id, config);
      patchPlugin(id, { configConfigured, status: computeStatus({ ...plugin, configConfigured }, plugin.enabled) });
      patchConfigDraft(id, {
        json: stringifyJson(config),
        status: t().pluginPreviewMutationHint,
        statusTone: 'warning',
      });
      pushToast(t().pluginPreviewMutationHint, 'info');
      return true;
    }

    const sent = requestAction('saveConfig', plugin, { data: config }, () => failConfig(id, 'saveConfig', t().pluginConfigTimeout));
    if (!sent) {
      failConfig(id, 'saveConfig', t().pluginSendFailed);
      return false;
    }
    patchConfigDraft(id, {
      json: stringifyJson(config),
      saving: true,
      status: `${t().settingRequestSent}: saveConfig`,
      statusTone: 'warning',
    });
    return true;
  }

  function requestDoc(id: string): boolean {
    const plugin = findPlugin(id);
    if (!plugin?.hasDoc || st().docs[id]?.loading) return false;

    if (st().mode !== 'live') {
      patchDoc(id, {
        content: PREVIEW_SKILL_DOCS[id] ?? `# ${plugin.name}\n\n${plugin.description}`,
        loaded: true,
        error: '',
      });
      return true;
    }

    if (!requestAction('getDoc', plugin, {}, () => patchDoc(id, { loading: false, error: t().pluginDocTimeout }))) {
      patchDoc(id, { loaded: false, loading: false, error: t().pluginSendFailed });
      return false;
    }
    patchDoc(id, { loaded: false, loading: true, error: '' });
    return true;
  }

  function handleList(requestId: string | undefined, content: unknown, error: string) {
    // 只兼容一条无编号的旧式列表回包。重试后必须带编号以区分新旧列表。
    if (!pendingList || (requestId === undefined ? listAttempts !== 1 : pendingList.requestId !== requestId)) return;
    removePendingList();
    if (error) {
      finishListWithError(error);
      return;
    }
    const rawList = Array.isArray(content) ? content : isRecord(content) ? content.plugins : undefined;
    if (!Array.isArray(rawList)) {
      finishListWithError(t().pluginInvalidList);
      return;
    }
    const plugins = normalizePluginList(rawList);
    if (rawList.length && !plugins.length) {
      finishListWithError(t().pluginInvalidList);
      return;
    }

    const previous = st();
    const retainedIds = new Set<string>();
    if (previous.mode === 'live') {
      const previousPlugins = new Map(previous.plugins.map((plugin) => [plugin.id, plugin]));
      for (const plugin of plugins) {
        const old = previousPlugins.get(plugin.id);
        if (old && samePluginFiles(old, plugin)) retainedIds.add(plugin.id);
      }
    } else {
      previewConfigs.clear();
    }
    pendingActions.forEach((action, id) => {
      if (!retainedIds.has(action.pluginId)) removePendingAction(id);
    });

    const selectedId = previous.selectedPluginId;
    patch({
      mode: 'live',
      plugins,
      loading: false,
      error: '',
      selectedPluginId: plugins.some((item) => item.id === selectedId) ? selectedId : null,
      togglingIds: previous.togglingIds.filter((id) => retainedIds.has(id)),
      configDrafts: retainEntries(previous.configDrafts, retainedIds),
      docs: retainEntries(previous.docs, retainedIds),
    });
    loadSelectedDetails();
  }

  function handlePluginMessage(act: string, content: unknown, msg: ServerMessage) {
    if (!transport.canSend()) return;
    const frame: Record<string, unknown> = isRecord(msg) ? msg : {};
    const wrapper = isRecord(msg.content) ? msg.content : {};
    const record = isRecord(content) ? content : {};
    const requestId = responseField('requestId', frame, wrapper, record);
    if (requestId === null) return;
    const error = normalizeServerError({
      ...msg,
      status: msg.status ?? asString(wrapper.status),
      error: msg.error ?? wrapper.error,
    });

    if (act === 'list') {
      handleList(requestId, content, error);
      return;
    }

    if (st().mode !== 'live' || requestId === undefined) return;
    const action = pendingActions.get(requestId);
    const id = responseField('id', frame, wrapper, record);
    if (!action || action.act !== act || action.pluginId !== id) return;
    const plugin = findPlugin(action.pluginId);
    if (!plugin) return;

    const updated = act === 'toggle' && isRecord(record.plugin) ? normalizePluginItem(record.plugin) : null;
    if (updated && (updated.id !== plugin.id || updated.kind !== plugin.kind || updated.name !== plugin.name)) return;
    removePendingAction(requestId);

    switch (action.act) {
      case 'toggle': {
        removeToggling(plugin.id);
        if (error) {
          pushToast(`${t().pluginToggleFailed}: ${error}`, 'error');
          return;
        }
        const enabled = firstBoolean(updated?.enabled, record.enabled, frame.enabled, action.enabled) ?? plugin.enabled;
        const status = updated?.status ?? parseStatus(record.status ?? frame.plugin_status ?? frame.status);
        patchPlugin(plugin.id, {
          enabled,
          status: status ?? computeStatus(plugin, enabled),
          statusDetail: updated?.statusDetail ?? plugin.statusDetail,
          configConfigured: updated?.configConfigured ?? plugin.configConfigured,
        });
        pushToast(t().pluginToggleSaved, 'success');
        return;
      }
      case 'getConfig':
      case 'getDefaultConfig': {
        const config = parseConfigObject(record.config ?? wrapper.config ?? frame.config);
        if (error || !config) {
          failConfig(plugin.id, action.act, error || t().pluginInvalidConfig);
          return;
        }
        const current = action.act === 'getConfig';
        patchConfigDraft(plugin.id, {
          ...(current ? { loaded: true, readError: '' } : {}),
          json: stringifyJson(config),
          error: '',
          loading: false,
          status: current ? t().serverConfigLoaded : t().defaultConfigLoaded,
          statusTone: 'success',
        });
        return;
      }
      case 'saveConfig': {
        if (error) {
          failConfig(plugin.id, action.act, error);
          return;
        }
        patchConfigDraft(plugin.id, {
          saving: false,
          status: t().serverConfigSaved,
          statusTone: 'success',
        });
        const status = parseStatus(record.status ?? frame.plugin_status);
        const configConfigured = firstBoolean(record.configConfigured, record.config_configured) ?? status !== 'needs_config';
        patchPlugin(plugin.id, {
          configConfigured,
          status: status ?? computeStatus({ ...plugin, configConfigured }, plugin.enabled),
          statusDetail: undefined,
        });
        pushToast(t().serverConfigSaved, 'success');
        return;
      }
      case 'getDoc': {
        const doc = [record.doc, record.markdown, record.content, wrapper.doc, frame.doc, msg.data, msg.content]
          .find((value): value is string => typeof value === 'string')
          ?? (typeof content === 'string' && content ? content : undefined);
        if (error || doc === undefined) {
          patchDoc(plugin.id, { loading: false, error: error || t().pluginInvalidDoc });
        } else {
          patchDoc(plugin.id, { content: doc, loaded: true, loading: false, error: '' });
        }
        return;
      }
    }
  }

  function resetConnection(selectedId = st().selectedPluginId) {
    removePendingList();
    pendingActions.forEach((_, id) => removePendingAction(id));
    listAttempts = 0;
    previewConfigs.clear();

    // 每条 WebSocket 都是新的读取范围，包含服务器地址和登录凭据的变化。
    const plugins = createPreviewPlugins();
    patch({
      mode: listRequested ? 'preview' : 'idle',
      plugins,
      loading: false,
      error: '',
      selectedPluginId: plugins.some((item) => item.id === selectedId) ? selectedId : null,
      togglingIds: [],
      configDrafts: {},
      docs: {},
    });
  }

  function onConnected() {
    resetConnection();
    if (listRequested) requestList();
    loadSelectedDetails();
  }

  function onDisconnected() {
    resetConnection();
    loadSelectedDetails();
  }

  function dispose() {
    listRequested = false;
    resetConnection(null);
  }

  return {
    store,
    getState: st,
    requestList,
    selectPlugin,
    closePluginDetail,
    togglePlugin,
    requestConfig,
    requestDefaultConfig,
    updateConfigJson,
    saveConfig,
    requestDoc,
    handlePluginMessage,
    onConnected,
    onDisconnected,
    dispose,
  };
}

function responseField(field: 'id' | 'requestId', ...sources: Record<string, unknown>[]) {
  const values = sources.map((source) => source[field]).filter((value) => value !== undefined);
  if (!values.length) return undefined;
  const [first] = values;
  return typeof first === 'string' && first && values.every((value) => value === first) ? first : null;
}

function firstBoolean(...values: unknown[]): boolean | undefined {
  return values.find((value): value is boolean => typeof value === 'boolean');
}

function samePluginFiles(previous: PluginItem, current: PluginItem) {
  return previous.name === current.name
    && previous.kind === current.kind
    && previous.path === current.path
    && previous.version === current.version
    && previous.configFile === current.configFile
    && previous.hasDoc === current.hasDoc;
}

function retainEntries<T>(entries: Record<string, T>, retainedIds: Set<string>): Record<string, T> {
  return Object.fromEntries(Object.entries(entries).filter(([id]) => retainedIds.has(id)));
}

export type PluginStore = ReturnType<typeof createPluginStore>;

export function normalizePluginList(raw: unknown[]): PluginItem[] {
  const seen = new Set<string>();
  const result: PluginItem[] = [];
  raw.forEach((entry) => {
    const item = normalizePluginItem(entry);
    if (!item || seen.has(item.id)) return;
    seen.add(item.id);
    result.push(item);
  });
  return result;
}

export function normalizePluginItem(raw: unknown): PluginItem | null {
  if (!isRecord(raw)) return null;
  const name = asString(raw.name).trim();
  if (!name) return null;
  const kind: PluginKind = raw.kind === 'skill' ? 'skill' : 'toolset';
  const id = asString(raw.id).trim() || `${kind}:${name}`;
  const enabled = typeof raw.enabled === 'boolean' ? raw.enabled : true;
  const configFile = asString(raw.configFile).trim()
    || asString(raw.config_file).trim()
    || asString(raw.config).trim()
    || undefined;
  const configConfigured = typeof raw.configConfigured === 'boolean'
    ? raw.configConfigured
    : typeof raw.config_configured === 'boolean'
      ? raw.config_configured
      : configFile
        ? undefined
        : true;
  const status: PluginStatus = parseStatus(raw.status)
    || (!enabled ? 'disabled' : configFile && configConfigured === false ? 'needs_config' : 'active');

  const rawTools = Array.isArray(raw.tools) ? raw.tools : [];
  const tools: PluginToolItem[] = rawTools
    .map((entry): PluginToolItem | null => {
      if (typeof entry === 'string' && entry.trim()) return { name: entry.trim() };
      if (!isRecord(entry)) return null;
      const toolName = asString(entry.name).trim();
      if (!toolName) return null;
      const description = asString(entry.description).trim() || undefined;
      return { name: toolName, description };
    })
    .filter((entry): entry is PluginToolItem => entry !== null);

  const triggers = Array.isArray(raw.triggers)
    ? raw.triggers.filter((item): item is string => typeof item === 'string' && Boolean(item.trim()))
    : undefined;

  const requires = isRecord(raw.requires) ? asString(raw.requires.php).trim() : '';

  return {
    id,
    name,
    kind,
    version: asString(raw.version).trim() || '0.0.0',
    description: asString(raw.description).trim(),
    author: asString(raw.author).trim() || undefined,
    email: asString(raw.email).trim() || undefined,
    repo: asString(raw.repo).trim() || undefined,
    path: asString(raw.path).trim() || undefined,
    requiresPhp: asString(raw.requiresPhp ?? raw.requires_php).trim() || requires || undefined,
    enabled,
    toggleable: typeof raw.toggleable === 'boolean' ? raw.toggleable : true,
    status,
    statusDetail: asString(raw.statusDetail ?? raw.status_detail).trim() || undefined,
    configFile,
    configConfigured,
    hasDoc: typeof raw.hasDoc === 'boolean'
      ? raw.hasDoc
      : typeof raw.has_doc === 'boolean'
        ? raw.has_doc
        : kind === 'skill' && !asString(raw.note).trim(),
    triggers: triggers?.length ? triggers : undefined,
    tools: tools.length ? tools : undefined,
    note: asString(raw.note).trim() || undefined,
  };
}

function computeStatus(item: PluginItem, enabled: boolean): PluginStatus {
  if (!enabled) return 'disabled';
  if (item.configFile && item.configConfigured === false) return 'needs_config';
  return 'active';
}

function isPreviewConfigReady(pluginId: string, config: Record<string, unknown>): boolean {
  if (pluginId === 'toolset:ImageMaker') {
    return Boolean(asString(config.api_key).trim() && asString(config.api_url).trim());
  }
  if (pluginId === 'toolset:Browser') {
    return Boolean(asString(config.chrome_path).trim());
  }
  return Object.keys(config).length > 0;
}

function emptyConfigDraft(): PluginConfigDraft {
  return {
    json: '',
    error: '',
    readError: '',
    loaded: false,
    loading: false,
    saving: false,
    status: '',
    statusTone: 'success',
  };
}

function parseStatus(value: unknown): PluginStatus | null {
  if (value === 'active' || value === 'needs_config' || value === 'disabled' || value === 'error') {
    return value;
  }
  return null;
}

function parseConfigObject(value: unknown): Record<string, unknown> | null {
  if (isRecord(value)) return value;
  if (typeof value !== 'string') return null;
  try {
    const parsed = JSON.parse(value);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function stringifyJson(value: Record<string, unknown>): string {
  return JSON.stringify(value, null, 2);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}
