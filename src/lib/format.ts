import type { FileKind } from "../types";

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const exponent = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / 1024 ** exponent;
  const digits = exponent === 0 || value >= 10 ? 0 : 1;
  return `${value.toFixed(digits)} ${units[exponent]}`;
}

let dateLocale = "zh-CN";
const dateFormatters = new Map<string, Intl.DateTimeFormat>();

function getDateFormatter(locale: string): Intl.DateTimeFormat {
  let formatter = dateFormatters.get(locale);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(locale, {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
    dateFormatters.set(locale, formatter);
  }
  return formatter;
}

/** Kept in sync by the i18n provider before children render. */
export function setDateLocale(locale: string): void {
  dateLocale = locale === "en" ? "en" : "zh-CN";
}

export function formatDate(iso: string): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";

  return getDateFormatter(dateLocale).format(date);
}

export function extensionOf(name: string): string {
  const dot = name.lastIndexOf(".");
  if (dot < 0 || dot === name.length - 1) return "";
  return name.slice(dot + 1).toLowerCase();
}

export function fileKind(name: string): FileKind {
  const extension = extensionOf(name);

  if (["jpg", "jpeg", "png", "gif", "webp", "avif", "svg", "bmp", "ico"].includes(extension)) {
    return "image";
  }
  if (["mp4", "webm", "mov", "m4v", "ogv"].includes(extension)) return "video";
  if (["mp3", "wav", "ogg", "flac", "m4a", "aac"].includes(extension)) return "audio";
  if (extension === "pdf") return "pdf";
  if (["md", "markdown"].includes(extension)) return "markdown";
  if (["csv", "tsv"].includes(extension)) return "csv";
  if (extension === "json") return "json";
  if (["xlsx", "xls", "xlsm", "ods"].includes(extension)) return "xlsx";
  if (extension === "docx") return "docx";
  if (["html", "htm"].includes(extension)) return "html";
  if (extension === "zip") return "zip";
  if (
    [
      "js",
      "mjs",
      "cjs",
      "ts",
      "tsx",
      "jsx",
      "css",
      "scss",
      "less",
      "sh",
      "bash",
      "zsh",
      "py",
      "rb",
      "go",
      "rs",
      "java",
      "c",
      "h",
      "cpp",
      "hpp",
      "cs",
      "php",
      "swift",
      "kt",
      "kts",
      "sql",
      "yaml",
      "yml",
      "toml",
      "ini",
      "xml",
      "vue",
      "svelte",
      "graphql",
      "gql",
    ].includes(extension) ||
    ["dockerfile", "makefile"].includes(name.toLowerCase())
  ) {
    return "code";
  }
  if (["txt", "log", "env"].includes(extension)) return "text";
  if (["tar", "gz", "tgz", "rar", "7z", "bz2", "xz"].includes(extension)) {
    return "archive";
  }
  return "other";
}

let translateError: ((message: string) => string) | null = null;

/** Registered by the i18n provider so server messages follow the active locale. */
export function setErrorTranslator(fn: ((message: string) => string) | null): void {
  translateError = fn;
}

export function messageOf(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  return translateError ? translateError(raw) : raw;
}

export function maskAccount(value?: string | null): string {
  if (!value) return "—";
  return value.length > 24 ? `${value.slice(0, 10)}…${value.slice(-10)}` : value;
}

/** Server-provided machine code for a failed request, when present. */
export function errorCodeOf(error: unknown): string | undefined {
  if (error && typeof error === "object" && "code" in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string") return code;
  }
  return undefined;
}
