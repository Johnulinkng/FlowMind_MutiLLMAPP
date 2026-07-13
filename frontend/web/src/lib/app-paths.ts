export const APP_BASE_PATH = "/workbench";

export function normalizeNextRouterPath(value: string | null | undefined): string {
  if (!value || !value.startsWith("/") || value.startsWith("//") || value.includes("\\")) {
    return "/";
  }

  let normalized = value;
  while (
    normalized === APP_BASE_PATH
    || normalized.startsWith(`${APP_BASE_PATH}/`)
    || normalized.startsWith(`${APP_BASE_PATH}?`)
    || normalized.startsWith(`${APP_BASE_PATH}#`)
  ) {
    normalized = normalized.slice(APP_BASE_PATH.length);
    if (!normalized || normalized.startsWith("?") || normalized.startsWith("#")) {
      normalized = `/${normalized}`;
    }
  }

  return normalized;
}

export function withAppBasePath(path: string): string {
  const routerPath = normalizeNextRouterPath(path);
  return routerPath === "/" ? APP_BASE_PATH : `${APP_BASE_PATH}${routerPath}`;
}
