import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";

const VAULT_PATH =
  process.env.VAULT_PATH?.trim() || join(process.cwd(), ".data", "vault.json");
const LEDGER_PATH =
  process.env.LEDGER_PATH?.trim() || join(dirname(VAULT_PATH), "usage-ledger.json");

type LedgerEntry = {
  period: string;
  classA: number;
  classB: number;
  updatedAt: string;
};

type LedgerFile = {
  version: 1;
  accounts: Record<string, LedgerEntry>;
};

export type LedgerSnapshot = {
  period: string;
  classA: number;
  classB: number;
  updatedAt: string | null;
  periodStart: string;
  periodEnd: string;
};

function emptyFile(): LedgerFile {
  return { version: 1, accounts: {} };
}

function readFile(): LedgerFile {
  if (!existsSync(LEDGER_PATH)) return emptyFile();
  try {
    const parsed = JSON.parse(readFileSync(LEDGER_PATH, "utf8")) as LedgerFile;
    if (parsed.version !== 1 || typeof parsed.accounts !== "object" || !parsed.accounts) {
      return emptyFile();
    }
    return parsed;
  } catch {
    return emptyFile();
  }
}

function writeFile(file: LedgerFile): void {
  const directory = dirname(LEDGER_PATH);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const temp = `${LEDGER_PATH}.tmp`;
  writeFileSync(temp, JSON.stringify(file, null, 2), { mode: 0o600 });
  renameSync(temp, LEDGER_PATH);
  chmodSync(LEDGER_PATH, 0o600);
}

function periodInfo(now = new Date()) {
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
  return {
    period: `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`,
    periodStart: start.toISOString(),
    periodEnd: end.toISOString(),
  };
}

export function recordOperation(
  accountKey: string,
  kind: "A" | "B",
  count = 1,
): void {
  if (!accountKey || count <= 0) return;
  const now = new Date();
  const { period } = periodInfo(now);
  const file = readFile();
  const current = file.accounts[accountKey];

  if (!current || current.period !== period) {
    file.accounts[accountKey] = {
      period,
      classA: 0,
      classB: 0,
      updatedAt: now.toISOString(),
    };
  }

  const entry = file.accounts[accountKey];
  if (kind === "A") entry.classA += Math.floor(count);
  else entry.classB += Math.floor(count);
  entry.updatedAt = now.toISOString();
  writeFile(file);
}

export function readLedger(accountKey: string): LedgerSnapshot {
  const { period, periodStart, periodEnd } = periodInfo();
  const entry = readFile().accounts[accountKey];
  if (!entry || entry.period !== period) {
    return {
      period,
      classA: 0,
      classB: 0,
      updatedAt: null,
      periodStart,
      periodEnd,
    };
  }
  return {
    period,
    classA: entry.classA,
    classB: entry.classB,
    updatedAt: entry.updatedAt,
    periodStart,
    periodEnd,
  };
}

export function clearLedger(): void {
  writeFile(emptyFile());
}
