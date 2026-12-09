export function apiUrl(path: string) {
  const suffix = path.startsWith("/") ? path : `/${path}`;
  return `/api${suffix}`;
}
