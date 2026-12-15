function normalizeBasePath(baseUrl: string | undefined): string {
  const raw = (baseUrl ?? '').trim();
  if (!raw || raw === '/' || raw === './' || raw === '.') {
    return '';
  }
  const withLeading = raw.startsWith('/') ? raw : `/${raw}`;
  return withLeading.replace(/\/+$/, '');
}

function getRuntimeBaseUrl(): string {
  if (typeof import.meta !== 'undefined') {
    const env = (import.meta as unknown as { env?: { BASE_URL?: string } }).env;
    if (env?.BASE_URL) return env.BASE_URL;
  }
  return '/';
}

/**
 * Strips the configured Vite base path (e.g. `/Financia/`) from `pathname`,
 * returning a clean app-relative route starting with `/` (`/` for root).
 */
export function stripBasePath(pathname: string, baseUrl: string = getRuntimeBaseUrl()): string {
  const normalizedPath = pathname.startsWith('/') ? pathname : `/${pathname}`;
  const base = normalizeBasePath(baseUrl);
  if (!base) {
    return normalizedPath || '/';
  }
  if (normalizedPath === base || normalizedPath === `${base}/`) {
    return '/';
  }
  if (normalizedPath.startsWith(`${base}/`)) {
    return normalizedPath.slice(base.length) || '/';
  }
  return normalizedPath;
}

/**
 * Prepends the configured Vite base path (e.g. `/Financia/`) to an app-relative
 * route without introducing duplicate slashes.
 */
export function withBasePath(appRoute: string, baseUrl: string = getRuntimeBaseUrl()): string {
  const cleanRoute = `/${(appRoute || '/').replace(/^\/+/, '')}`;
  const base = normalizeBasePath(baseUrl);
  if (!base) {
    return cleanRoute;
  }
  return cleanRoute === '/' ? `${base}/` : `${base}${cleanRoute}`;
}
