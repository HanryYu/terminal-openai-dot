import type {DotBackend} from './backend.js';
import {getCloudCredentials} from './cloud-auth.js';
import {safeText} from './state.js';

export type PanelComputer = {
  id: string;
  name: string;
  kind: string;
  status: string;
  attached: boolean;
};

export type PanelRoutine = {
  id: string;
  title: string;
  enabled: boolean;
  schedule: string;
  nextRunAt?: string;
  lastRunAt?: string;
};

export type PanelPlugin = {
  id: string;
  name: string;
  enabled: boolean;
  status?: string;
};

export type PanelChannels = {
  slackConnected: boolean;
  slackWorkspaces: number;
  phoneBound: boolean;
  phoneStatus?: string;
};

export type PanelProfile = {
  name: string;
  status: string;
  paused: boolean;
  lastCheckInAt?: string;
  model?: string;
};

export type DotPanelData = {
  loading: boolean;
  loadedAt?: number;
  error?: string;
  profile?: PanelProfile;
  computers: PanelComputer[];
  routines: PanelRoutine[];
  plugins: PanelPlugin[];
  channels?: PanelChannels;
  threadsCount?: number;
};

export const EMPTY_PANEL_DATA: DotPanelData = {
  loading: false,
  computers: [],
  routines: [],
  plugins: [],
};

export type DemoLang = 'en' | 'zh';

export function createDemoPanelData(lang: DemoLang = 'zh'): DotPanelData {
  const routines =
    lang === 'en'
      ? [
          {
            id: 'auto-1',
            title: 'Daily Progress Digest',
            enabled: true,
            schedule: 'Daily 09:00',
            nextRunAt: new Date(Date.now() + 3 * 3600_000).toISOString(),
          },
          {
            id: 'auto-2',
            title: 'Repo Health Check',
            enabled: true,
            schedule: 'Weekdays 18:00',
            nextRunAt: new Date(Date.now() + 9 * 3600_000).toISOString(),
          },
          {
            id: 'auto-3',
            title: 'Weekly Draft Summary',
            enabled: false,
            schedule: 'Fri 17:00',
          },
        ]
      : [
          {
            id: 'auto-1',
            title: '每日进展汇总',
            enabled: true,
            schedule: 'Daily 09:00',
            nextRunAt: new Date(Date.now() + 3 * 3600_000).toISOString(),
          },
          {
            id: 'auto-2',
            title: '代码库巡检',
            enabled: true,
            schedule: 'Weekdays 18:00',
            nextRunAt: new Date(Date.now() + 9 * 3600_000).toISOString(),
          },
          {
            id: 'auto-3',
            title: '周报草稿整理',
            enabled: false,
            schedule: 'Fri 17:00',
          },
        ];

  return {
    loading: false,
    loadedAt: Date.now(),
    profile: {
      name: 'Dot · Demo',
      status: 'active',
      paused: false,
      lastCheckInAt: new Date(Date.now() - 4 * 60_000).toISOString(),
    },
    computers: [
      {id: 'env-local', name: 'MacBook Pro', kind: 'user', status: 'connected', attached: true},
      {id: 'env-cloud', name: 'OpenAI Cloud', kind: 'openai_cloud', status: 'ready', attached: false},
    ],
    routines,
    plugins: [
      {id: 'plg-1', name: 'GitHub', enabled: true, status: 'installed'},
      {id: 'plg-2', name: 'Slack', enabled: true, status: 'installed'},
      {id: 'plg-3', name: 'Notion', enabled: true, status: 'installed'},
      {id: 'plg-4', name: 'Linear', enabled: false, status: 'installed'},
    ],
    channels: {
      slackConnected: true,
      slackWorkspaces: 2,
      phoneBound: true,
      phoneStatus: 'active',
    },
    threadsCount: 0,
  };
}

export function formatRelativeTime(iso?: string, nowMs: number = Date.now()): string {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '';
  const diffSec = Math.round((ts - nowMs) / 1000);
  const abs = Math.abs(diffSec);
  if (abs < 60) return diffSec >= 0 ? 'soon' : 'now';
  const mins = Math.round(abs / 60);
  if (mins < 60) return diffSec >= 0 ? `in ${mins}m` : `${mins}m ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return diffSec >= 0 ? `in ${hours}h` : `${hours}h ago`;
  const days = Math.round(hours / 24);
  return diffSec >= 0 ? `in ${days}d` : `${days}d ago`;
}

function normalizeComputers(data: any): PanelComputer[] {
  const list = Array.isArray(data?.computers) ? data.computers : [];
  return list
    .filter((c: any) => c && typeof c === 'object')
    .map((c: any, idx: number) => ({
      id: typeof c.environment_id === 'string' ? c.environment_id : `env-${idx}`,
      name: safeText(c.display_name ?? (c.kind === 'openai_cloud' ? 'Cloud' : 'Computer')) || 'Computer',
      kind: typeof c.kind === 'string' ? c.kind : 'user',
      status:
        typeof c.status === 'string'
          ? c.status
          : c.kind === 'openai_cloud'
            ? 'cloud'
            : 'unknown',
      attached: c.is_attached === true,
    }))
    .sort((a: PanelComputer, b: PanelComputer) => {
      if (a.attached !== b.attached) return a.attached ? -1 : 1;
      const aConn = a.status === 'connected' ? 1 : 0;
      const bConn = b.status === 'connected' ? 1 : 0;
      if (aConn !== bConn) return bConn - aConn;
      return a.name.localeCompare(b.name);
    });
}

function normalizeRoutines(data: any, dotId: string): PanelRoutine[] {
  const items = Array.isArray(data?.items) ? data.items : [];
  const prefix = dotId.split('~')[0];
  const matched = items.filter((a: any) => {
    if (!a || typeof a !== 'object') return false;
    if (!a.aeon_id) return false;
    return a.aeon_id === dotId || a.aeon_id === prefix;
  });
  const source = matched.length > 0 ? matched : items;
  return source
    .filter((a: any) => a && typeof a === 'object')
    .map((a: any, idx: number) => {
      const nextRunAt = Array.isArray(a.next_run_times) && typeof a.next_run_times[0] === 'string'
        ? a.next_run_times[0]
        : undefined;
      const lastRunAt = typeof a.last_run_time === 'string' ? a.last_run_time : undefined;
      const schedule = safeText(a.display_schedule ?? a.schedule ?? '');
      return {
        id: typeof a.id === 'string' ? a.id : `auto-${idx}`,
        title: safeText(a.display_title ?? a.title ?? 'Untitled routine') || 'Untitled routine',
        enabled: a.is_enabled === true,
        schedule,
        nextRunAt,
        lastRunAt,
      };
    })
    .sort((a: PanelRoutine, b: PanelRoutine) => {
      if (a.enabled !== b.enabled) return a.enabled ? -1 : 1;
      const ta = a.nextRunAt ? Date.parse(a.nextRunAt) : Infinity;
      const tb = b.nextRunAt ? Date.parse(b.nextRunAt) : Infinity;
      if (ta !== tb) return ta - tb;
      return a.title.localeCompare(b.title);
    });
}

function normalizePlugins(data: any): PanelPlugin[] {
  const list = Array.isArray(data?.plugins) ? data.plugins : Array.isArray(data?.items) ? data.items : [];
  return list
    .filter((p: any) => p && typeof p === 'object')
    .map((p: any, idx: number) => ({
      id: typeof p.id === 'string' ? p.id : `plugin-${idx}`,
      name: safeText(p.name ?? p.id ?? 'Plugin') || 'Plugin',
      enabled: p.enabled !== false && !p.disabled_reason,
      status: typeof p.status === 'string' ? p.status : undefined,
    }))
    .sort((a: PanelPlugin, b: PanelPlugin) => {
      if (a.enabled !== b.enabled) return a.enabled ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
}

export async function loadDotPanelData(
  backend: DotBackend,
  options: {
    dotId: string;
    rootThreadId?: string | null;
    fetch?: typeof globalThis.fetch;
    timeoutMs?: number;
  },
): Promise<DotPanelData> {
  const credentials = await getCloudCredentials(backend);
  const fetcher = options.fetch ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? 12_000;
  const tboId = encodeURIComponent(options.dotId);

  const safeGet = async (path: string): Promise<any | null> => {
    try {
      const response = await fetcher(new URL(path, credentials.backendOrigin), {
        method: 'GET',
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
        headers: {
          authorization: `Bearer ${credentials.token}`,
          'ChatGPT-Account-ID': credentials.accountId,
          accept: 'application/json',
        },
      });
      if (!response.ok) return null;
      return await response.json();
    } catch {
      return null;
    }
  };

  const computersPath = options.rootThreadId
    ? `/backend-api/tbo/${tboId}/computers?expected_thread_id=${encodeURIComponent(options.rootThreadId)}`
    : `/backend-api/tbo/${tboId}/computers`;

  const [tbo, computersRaw, automationsRaw, pluginsRaw, slackRaw, phoneRaw, threadsRaw] = await Promise.all([
    safeGet(`/backend-api/tbo/${tboId}`),
    safeGet(computersPath),
    safeGet('/backend-api/automations'),
    safeGet('/backend-api/ps/plugins/installed'),
    safeGet(`/backend-api/tbo/${tboId}/channels/slack`),
    safeGet(`/backend-api/tbo/${tboId}/channels/phone`),
    safeGet(`/backend-api/tbo/${tboId}/threads?limit=25&include_hidden=false`),
  ]);

  const profile: PanelProfile | undefined = tbo
    ? {
        name: safeText(tbo.display_name ?? 'Dot') || 'Dot',
        status: safeText(tbo.is_paused || tbo.is_admin_paused ? 'paused' : tbo.status ?? 'active'),
        paused: !!(tbo.is_paused || tbo.is_admin_paused),
        lastCheckInAt: typeof tbo.last_check_in_at === 'string' ? tbo.last_check_in_at : undefined,
        model: typeof tbo.model_preference === 'string' ? safeText(tbo.model_preference) : undefined,
      }
    : undefined;

  const channels: PanelChannels | undefined =
    slackRaw || phoneRaw
      ? {
          slackConnected: !!slackRaw?.connection,
          slackWorkspaces: Array.isArray(slackRaw?.workspaces) ? slackRaw.workspaces.length : 0,
          phoneBound: !!phoneRaw?.binding,
          phoneStatus: typeof phoneRaw?.texting_status === 'string' ? safeText(phoneRaw.texting_status) : undefined,
        }
      : undefined;

  const threadsCount = Array.isArray(threadsRaw?.items) ? threadsRaw.items.length : undefined;

  return {
    loading: false,
    loadedAt: Date.now(),
    profile,
    computers: normalizeComputers(computersRaw),
    routines: normalizeRoutines(automationsRaw, options.dotId),
    plugins: normalizePlugins(pluginsRaw),
    channels,
    threadsCount,
  };
}
