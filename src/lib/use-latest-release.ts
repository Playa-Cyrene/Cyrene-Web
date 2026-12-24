import {useEffect, useState} from 'react';
import {
  LATEST_RELEASE_API,
  UNGH_RELEASE_API,
  normalizeRelease,
  normalizeUnghRelease,
  pickNewer,
  type ReleaseInfo,
} from './latest-release';

const CACHE_KEY = 'cyrene-latest-release';
const CACHE_TTL_MS = 10 * 60 * 1000;
/** 两个来源都没拿到时只短暂缓存，避免一次限流或断网让页面停在旧版本 10 分钟。 */
const FAILURE_TTL_MS = 60 * 1000;
const FETCH_TIMEOUT_MS = 5000;

const SOURCES: ReadonlyArray<{url: string; headers?: Record<string, string>; parse: (json: unknown) => ReleaseInfo | null}> = [
  {url: LATEST_RELEASE_API, headers: {Accept: 'application/vnd.github+json'}, parse: normalizeRelease},
  // GitHub API 未登录每个 IP 每小时只有 60 次额度，共享出口或国内网络下经常失败，所以同时查一个不受该额度限制的代理。
  {url: UNGH_RELEASE_API, parse: normalizeUnghRelease},
];

/**
 * 先用构建时写入的版本渲染（无需等网络，也是失败时的兜底），挂载后同时向 GitHub API 与 ungh.cc 查询，
 * 哪个先返回更新的版本就先显示哪个。成功结果在会话内缓存 10 分钟。
 */
export function useLatestRelease(initial: ReleaseInfo): ReleaseInfo {
  const [release, setRelease] = useState(initial);

  useEffect(() => {
    const cached = readCache();
    if (cached !== undefined) {
      if (cached) setRelease((current) => pickNewer(current, cached));
      return undefined;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    let best: ReleaseInfo | null = null;
    const lookups = SOURCES.map(({url, headers, parse}) =>
      fetch(url, {signal: controller.signal, headers})
        .then((response) => (response.ok ? response.json() : null))
        .then((json: unknown) => {
          const latest = json ? parse(json) : null;
          if (!latest) return;
          best = best ? pickNewer(best, latest) : latest;
          setRelease((current) => pickNewer(current, latest));
        })
        // 网络失败、超时或额度用完时保留已有版本，页面不报错
        .catch(() => {}),
    );
    void Promise.all(lookups).then(() => {
      window.clearTimeout(timer);
      if (!controller.signal.aborted || best) writeCache(best);
    });
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, []);

  return release;
}

/** 返回 undefined 表示没有可用缓存；null 表示刚查过但没有拿到有效版本。 */
function readCache(): ReleaseInfo | null | undefined {
  try {
    const raw = window.sessionStorage.getItem(CACHE_KEY);
    if (!raw) return undefined;
    const parsed = JSON.parse(raw) as {at?: number; release?: ReleaseInfo | null};
    if (typeof parsed.at !== 'number') return undefined;
    const ttl = parsed.release ? CACHE_TTL_MS : FAILURE_TTL_MS;
    if (Date.now() - parsed.at > ttl) return undefined;
    return parsed.release ?? null;
  } catch {
    return undefined;
  }
}

function writeCache(release: ReleaseInfo | null): void {
  try {
    window.sessionStorage.setItem(CACHE_KEY, JSON.stringify({at: Date.now(), release}));
  } catch {
    // 隐私模式等场景下存储不可用，只是少一层缓存
  }
}
