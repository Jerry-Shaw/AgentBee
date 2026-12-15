import { pluginStatus } from './pluginStore';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ClientPluginAct, ClientPluginRequest, ServerMessage } from '../protocol/types';
import { createPluginStore, type PluginStore, type PluginTransport } from './pluginStore';
import { clearToasts } from './toastStore';

interface SentPluginRequest {
  act: ClientPluginAct;
  payload: Omit<ClientPluginRequest['content'], 'act'>;
}

function createMockTransport(connected = true) {
  const sent: SentPluginRequest[] = [];
  let online = connected;
  const transport: PluginTransport = {
    canSend: () => online,
    sendPluginAct: (act, payload = {}) => {
      if (!online) return false;
      sent.push({ act, payload });
      return true;
    },
  };
  return {
    transport,
    sent,
    setOnline: (value: boolean) => { online = value; },
  };
}

function lastRequest(mock: ReturnType<typeof createMockTransport>, act: ClientPluginAct, id?: string) {
  return mock.sent.filter((entry) => entry.act === act && (!id || entry.payload.id === id)).at(-1)!;
}

function reply(
  store: PluginStore,
  request: SentPluginRequest,
  data: unknown,
  override: Partial<ServerMessage & { id: string }> = {},
) {
  const frame = {
    type: 'plugin',
    status: 'success',
    act: request.act,
    requestId: request.payload.requestId,
    id: request.payload.id,
    data,
    ...override,
  };
  store.handlePluginMessage(frame.act, data, frame);
}

const imageMaker = {
  id: 'toolset:ImageMaker', name: 'ImageMaker', kind: 'toolset',
  config: 'required', configured: false,
};
const browser = {
  id: 'toolset:Browser', name: 'Browser', kind: 'toolset', config: 'optional',
};
const skill = {
  id: 'skill:SkillCreator', name: 'SkillCreator', kind: 'skill',
};

describe('pluginStore', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('window', globalThis);
    clearToasts();
  });

  afterEach(() => {
    clearToasts();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('falls back to preview mode when offline or backend has no process_plugin handler', () => {
    const mock = createMockTransport(false);
    const store = createPluginStore({ transport: mock.transport, probeTimeoutMs: 200 });

    store.requestList();
    expect(store.getState().mode).toBe('preview');
    expect(store.getState().plugins.length).toBeGreaterThanOrEqual(7);
    expect(mock.sent).toHaveLength(0);

    mock.setOnline(true);
    store.requestList(true);
    expect(store.getState().loading).toBe(true);
    expect(mock.sent).toEqual([{ act: 'list', payload: { requestId: expect.any(String) } }]);

    vi.advanceTimersByTime(250);
    expect(store.getState().loading).toBe(false);
    expect(store.getState().mode).toBe('preview');
    store.dispose();
  });

  it('switches to live mode and handles toggle + config save over WS', () => {
    const mock = createMockTransport(true);
    const store = createPluginStore({ transport: mock.transport, probeTimeoutMs: 200 });

    store.requestList();
    reply(store, lastRequest(mock, 'list'), [
      {
        id: 'toolset:ImageMaker',
        name: 'ImageMaker',
        kind: 'toolset',
        version: '1.0.0',
        description: 'Generate images',
        enabled: true,
        config: 'required',
        configured: false,
      },
    ]);

    expect(store.getState().mode).toBe('live');
    expect(store.getState().plugins).toHaveLength(1);
    expect(pluginStatus(store.getState().plugins[0])).toBe('needs_config');

    store.selectPlugin('toolset:ImageMaker');
    expect(mock.sent.some((item) => item.act === 'getConfig')).toBe(true);

    reply(store, lastRequest(mock, 'getConfig'), {
      config: { api_url: 'https://api.openai.com', api_key: '' },
    });

    expect(store.getState().configDrafts['toolset:ImageMaker']?.json).toContain('api.openai.com');

    store.updateConfigJson('toolset:ImageMaker', '{"api_url":"https://api.openai.com","api_key":"sk-test"}');
    expect(store.saveConfig('toolset:ImageMaker')).toBe(true);
    expect(store.getState().configDrafts['toolset:ImageMaker']?.saving).toBe(true);

    reply(store, lastRequest(mock, 'saveConfig'), {
      configured: true,
    });

    expect(store.getState().configDrafts['toolset:ImageMaker']?.saving).toBe(false);
    expect(pluginStatus(store.getState().plugins[0])).toBe('active');
    expect(store.getState().plugins[0].configured).toBe(true);

    expect(store.togglePlugin('toolset:ImageMaker', false)).toBe(true);
    expect(store.getState().togglingIds).toContain('toolset:ImageMaker');
    reply(store, lastRequest(mock, 'toggle'), {
      enabled: false,
    });

    expect(store.getState().togglingIds).toEqual([]);
    expect(store.getState().plugins[0].enabled).toBe(false);
    expect(pluginStatus(store.getState().plugins[0])).toBe('disabled');
    store.dispose();
  });

  it('supports preview-mode config edit transitioning ImageMaker from needs_config to active', () => {
    const mock = createMockTransport(false);
    const store = createPluginStore({ transport: mock.transport });

    store.requestList();
    store.selectPlugin('toolset:ImageMaker');
    expect(pluginStatus(store.getState().plugins.find((p) => p.id === 'toolset:ImageMaker')!)).toBe('needs_config');

    store.updateConfigJson('toolset:ImageMaker', JSON.stringify({
      api_url: 'https://api.openai.com',
      api_key: 'demo-key',
      model_id: 'gpt-image-2',
    }));
    expect(store.saveConfig('toolset:ImageMaker')).toBe(true);
    expect(pluginStatus(store.getState().plugins.find((p) => p.id === 'toolset:ImageMaker')!)).toBe('active');
    store.dispose();
  });

  it('loads skill docs in preview and live modes', () => {
    const mock = createMockTransport(false);
    const store = createPluginStore({ transport: mock.transport });
    store.requestList();
    store.selectPlugin('skill:SkillCreator');
    store.requestDoc(skill.id);
    expect(store.getState().docs['skill:SkillCreator']?.content).toContain('SkillCreator');

    mock.setOnline(true);
    store.onConnected();
    const list = lastRequest(mock, 'list');
    reply(store, list, [skill]);
    store.requestDoc(skill.id);
    expect(mock.sent.some((item) => item.act === 'getDoc')).toBe(true);
    expect(store.getState().docs[skill.id]?.content).toBe('');
    reply(store, lastRequest(mock, 'getDoc'), { doc: '# Real Skill Doc' });
    expect(store.getState().docs[skill.id]?.content).toBe('# Real Skill Doc');
    store.dispose();
  });

  it('discards preview edits when the current connection confirms its live list', () => {
    const mock = createMockTransport();
    const store = createPluginStore({ transport: mock.transport });
    store.requestList();
    const list = lastRequest(mock, 'list');
    vi.advanceTimersByTime(1900);
    expect(store.getState().mode).toBe('preview');

    store.selectPlugin(imageMaker.id);
    store.updateConfigJson(imageMaker.id, '{"value":"preview"}');
    expect(store.saveConfig(imageMaker.id)).toBe(true);
    reply(store, list, [imageMaker]);
    expect(store.getState().mode).toBe('live');
    expect(store.getState().plugins[0].config).toBe('required');
    expect(store.getState().configDrafts[imageMaker.id]).toMatchObject({ loaded: false, json: '', loading: true });
    expect(store.saveConfig(imageMaker.id)).toBe(false);
    expect(mock.sent.filter((entry) => entry.act === 'saveConfig')).toEqual([]);

    reply(store, lastRequest(mock, 'getConfig'), { config: { from: 'live' } });
    expect(store.saveConfig(imageMaker.id)).toBe(true);
    expect(lastRequest(mock, 'saveConfig').payload.data).toEqual({ from: 'live' });
    store.dispose();
  });

  it('reprobes on reconnect and ignores the previous connection’s configuration, docs and pending operations', () => {
    const mock = createMockTransport();
    const store = createPluginStore({ transport: mock.transport });
    store.requestList();
    reply(store, lastRequest(mock, 'list'), [imageMaker, skill]);
    store.selectPlugin(imageMaker.id);
    reply(store, lastRequest(mock, 'getConfig'), { config: { value: 'A' } });
    expect(store.getState().configDrafts[imageMaker.id]?.loaded).toBe(true);
    store.saveConfig(imageMaker.id);
    const oldSave = lastRequest(mock, 'saveConfig');
    store.togglePlugin(imageMaker.id, false);
    const oldToggle = lastRequest(mock, 'toggle');
    store.selectPlugin(skill.id);
    store.requestDoc(skill.id);
    const oldDoc = lastRequest(mock, 'getDoc');
    reply(store, oldDoc, { doc: '# Server A' });
    expect(store.getState().docs[skill.id]?.content).toBe('# Server A');

    mock.setOnline(false);
    store.onDisconnected();
    expect(store.getState()).toMatchObject({ mode: 'preview', togglingIds: [], configDrafts: {} });
    expect(store.getState().configDrafts[imageMaker.id]).toBeUndefined();
    expect(store.getState().docs[skill.id]?.content).not.toContain('Server A');
    mock.setOnline(true);
    store.onConnected();
    expect(mock.sent.filter((entry) => entry.act === 'list')).toHaveLength(2);
    reply(store, lastRequest(mock, 'list'), [imageMaker, skill]);
    expect(store.getState().mode).toBe('live');
    store.requestDoc(skill.id);
    expect(store.getState().docs[skill.id]).toMatchObject({ content: '', loading: true });

    reply(store, oldSave, { status: 'active' });
    reply(store, oldToggle, { enabled: false });
    reply(store, oldDoc, { doc: '# Server A again' });
    expect(store.getState().plugins[0]).toMatchObject({ enabled: true, configured: false });
    expect(store.getState().docs[skill.id]).toMatchObject({ content: '', loading: true });
    store.selectPlugin(imageMaker.id);
    expect(store.getState().configDrafts[imageMaker.id]).toMatchObject({ loaded: false, json: '' });
    expect(store.saveConfig(imageMaker.id)).toBe(false);
    reply(store, lastRequest(mock, 'getConfig'), { config: { value: 'B' } });
    reply(store, lastRequest(mock, 'getDoc'), { doc: '# Server B' });
    expect(store.saveConfig(imageMaker.id)).toBe(true);
    expect(lastRequest(mock, 'saveConfig').payload.data).toEqual({ value: 'B' });
    expect(store.getState().docs[skill.id]?.content).toBe('# Server B');
    store.dispose();
  });

  it('waits for explicit retry after reading errors and treats an empty document as loaded', () => {
    const mock = createMockTransport();
    const store = createPluginStore({ transport: mock.transport });
    store.requestList();
    reply(store, lastRequest(mock, 'list'), [imageMaker]);
    store.selectPlugin(imageMaker.id);
    reply(store, lastRequest(mock, 'getConfig'), {}, { status: 'error', error: 'no config' });
    store.requestDoc(imageMaker.id);
    reply(store, lastRequest(mock, 'getDoc'), {}, { status: 'error', error: 'no doc' });
    expect(store.getState().configDrafts[imageMaker.id]).toMatchObject({ loaded: false, readError: expect.stringContaining('no config') });
    expect(store.getState().docs[imageMaker.id]).toMatchObject({ loaded: false, error: expect.stringContaining('no doc') });

    vi.advanceTimersByTime(12_001);
    store.closePluginDetail();
    store.selectPlugin(imageMaker.id);
    expect(mock.sent.map((entry) => entry.act)).toEqual(['list', 'getConfig', 'getDoc']);
    expect(store.requestConfig(imageMaker.id)).toBe(true);
    expect(store.requestDoc(imageMaker.id)).toBe(true);
    reply(store, lastRequest(mock, 'getConfig'), { config: {} });
    reply(store, lastRequest(mock, 'getDoc'), { doc: '' });
    expect(store.getState().configDrafts[imageMaker.id]).toMatchObject({ loaded: true, readError: '', json: '{}' });
    expect(store.getState().docs[imageMaker.id]).toMatchObject({ loaded: true, error: '', content: '' });
    store.closePluginDetail();
    store.selectPlugin(imageMaker.id);
    expect(mock.sent.map((entry) => entry.act)).toEqual(['list', 'getConfig', 'getDoc', 'getConfig', 'getDoc']);
    store.dispose();
  });

  it('does not authorize saving after a send failure, a default template, or a malformed current config', () => {
    const mock = createMockTransport();
    const store = createPluginStore({ transport: mock.transport });
    store.requestList();
    reply(store, lastRequest(mock, 'list'), [imageMaker]);
    vi.spyOn(mock.transport, 'sendPluginAct').mockReturnValueOnce(false);
    store.selectPlugin(imageMaker.id);
    expect(store.getState().configDrafts[imageMaker.id].readError).toBeTruthy();
    store.selectPlugin(imageMaker.id);
    expect(mock.sent.map((entry) => entry.act)).toEqual(['list']);

    store.requestDefaultConfig(imageMaker.id);
    reply(store, lastRequest(mock, 'getDefaultConfig'), { config: { template: true } });
    expect(store.getState().configDrafts[imageMaker.id]).toMatchObject({ loaded: false, json: expect.stringContaining('template') });
    expect(store.saveConfig(imageMaker.id)).toBe(false);

    store.requestConfig(imageMaker.id);
    reply(store, lastRequest(mock, 'getConfig'), { config: [] });
    expect(store.getState().configDrafts[imageMaker.id]).toMatchObject({ loaded: false, readError: expect.any(String) });
    expect(store.saveConfig(imageMaker.id)).toBe(false);
    expect(mock.sent.filter((entry) => entry.act === 'saveConfig')).toEqual([]);
    store.dispose();
  });

  it('matches concurrent and retried reads by request, action and plugin ID', () => {
    const mock = createMockTransport();
    const store = createPluginStore({ transport: mock.transport });
    store.requestList();
    reply(store, lastRequest(mock, 'list'), [imageMaker, browser]);
    store.selectPlugin(imageMaker.id);
    const first = lastRequest(mock, 'getConfig', imageMaker.id);
    store.selectPlugin(browser.id);
    const second = lastRequest(mock, 'getConfig', browser.id);

    reply(store, first, { config: { value: 'wrong action' } }, { act: 'getDefaultConfig' });
    reply(store, first, { config: { value: 'wrong target' } }, { id: browser.id });
    reply(store, first, { config: { value: 'conflicting target' }, id: browser.id });
    reply(store, first, { config: { value: 'no id' } }, { id: undefined });
    reply(store, first, { config: { value: 'no request' } }, { requestId: undefined });
    expect(store.getState().configDrafts[imageMaker.id]).toMatchObject({ loaded: false, loading: true });
    expect(store.getState().configDrafts[browser.id]).toMatchObject({ loaded: false, loading: true });
    reply(store, second, { config: { value: 'Browser' } });
    expect(store.getState().configDrafts[browser.id]?.json).toContain('Browser');

    vi.advanceTimersByTime(12_001);
    expect(store.getState().configDrafts[imageMaker.id]).toMatchObject({ loaded: false, loading: false });
    store.requestConfig(imageMaker.id);
    const retry = lastRequest(mock, 'getConfig', imageMaker.id);
    reply(store, first, { config: { value: 'late ImageMaker' } });
    expect(store.getState().configDrafts[imageMaker.id]).toMatchObject({ loaded: false, loading: true, json: '' });
    reply(store, retry, { config: { value: 'new ImageMaker' } });
    expect(store.getState().configDrafts[imageMaker.id]?.json).toContain('new ImageMaker');
    store.dispose();
  });

  it('discards a successful read when the live list changes the same plugin’s config file', () => {
    const mock = createMockTransport();
    const store = createPluginStore({ transport: mock.transport });
    store.requestList();
    reply(store, lastRequest(mock, 'list'), [imageMaker]);
    store.selectPlugin(imageMaker.id);
    reply(store, lastRequest(mock, 'getConfig'), { config: { original: true } });

    store.requestList(true);
    reply(store, lastRequest(mock, 'list'), [{ ...imageMaker, version: '2.0.0' }]);
    expect(store.getState().configDrafts[imageMaker.id]).toMatchObject({ loaded: false, loading: true, json: '' });
    expect(store.saveConfig(imageMaker.id)).toBe(false);
    reply(store, lastRequest(mock, 'getConfig'), { config: { updated: true } });
    expect(store.getState().configDrafts[imageMaker.id]?.json).toContain('updated');
    store.dispose();
  });
});
