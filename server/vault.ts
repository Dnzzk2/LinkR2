import { createCipheriv, createDecipheriv, randomBytes, randomUUID, scryptSync } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { clearLedger } from "./ledger";

const VAULT_PATH = process.env.VAULT_PATH?.trim() || join(process.cwd(), ".data", "vault.json");
const KDF = { name: "scrypt", N: 32768, r: 8, p: 1 } as const;
const KEY_BYTES = 32;

export type R2Target = {
  endpoint: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucket?: string;
  accountId?: string;
};

export type ConnectionQuota = {
  storageGB: number;
  classA: number;
  classB: number;
};

const DEFAULT_QUOTA: ConnectionQuota = {
  storageGB: 10,
  classA: 1_000_000,
  classB: 10_000_000,
};
const MAX_QUOTA = DEFAULT_QUOTA;
const FREE_QUOTA_ERROR =
  "额度不能超过 Cloudflare 免费额度：10 GB / 100 万 Class A / 1000 万 Class B。";

export type ConnectionInput = {
  name?: string;
  accountLabel?: string;
  accountId?: string;
  endpoint: string;
  region?: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucket?: string;
  quota?: Partial<ConnectionQuota>;
  analyticsToken?: string;
  publicBaseUrl?: string;
};

export type PublicConnection = {
  id: string;
  name: string;
  accountId?: string;
  accountKey: string;
  accountLabel?: string;
  endpoint: string;
  region: string;
  bucket?: string;
  quota: ConnectionQuota;
  hasAnalyticsToken: boolean;
  publicBaseUrl?: string;
  createdAt: string;
};

export type QuotaPolicy = {
  blockUploads: boolean;
  blockCopies: boolean;
  blockDownloads: boolean;
  blockLists: boolean;
  blockOnStorage: boolean;
  blockOnClassA: boolean;
  blockOnClassB: boolean;
  warningPercent: number;
  hardPercent: number;
  unknownUsage: "allow" | "block";
};

export const DEFAULT_QUOTA_POLICY: QuotaPolicy = {
  blockUploads: true,
  blockCopies: true,
  blockDownloads: false,
  blockLists: false,
  blockOnStorage: true,
  blockOnClassA: true,
  blockOnClassB: true,
  warningPercent: 80,
  hardPercent: 100,
  unknownUsage: "allow",
};

type SealedSecret = { iv: string; tag: string; data: string };

type StoredConnection = {
  id: string;
  name: string;
  accountId?: string;
  accountLabel?: string;
  endpoint: string;
  region: string;
  bucket?: string;
  quota?: ConnectionQuota;
  publicBaseUrl?: string;
  analyticsToken?: SealedSecret;
  accessKeyId: SealedSecret;
  secretAccessKey: SealedSecret;
  createdAt: string;
};

type VaultFile = {
  version: 1;
  kdf: { name: "scrypt"; salt: string; N: number; r: number; p: number };
  verifier: SealedSecret;
  connections: StoredConnection[];
  quotaPolicy?: QuotaPolicy;
};

export class VaultError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "VaultError";
    this.status = status;
  }
}

let unlockedKey: Buffer | null = null;

function vaultPath() {
  return VAULT_PATH;
}

function readVault(): VaultFile | null {
  if (!existsSync(vaultPath())) return null;
  try {
    const parsed = JSON.parse(readFileSync(vaultPath(), "utf8")) as VaultFile;
    if (parsed.version !== 1 || !Array.isArray(parsed.connections)) {
      throw new Error("unsupported vault format");
    }
    return parsed;
  } catch {
    throw new VaultError(500, "Vault 文件损坏，无法读取。");
  }
}

function writeVault(file: VaultFile) {
  const path = vaultPath();
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temp = `${path}.tmp`;
  writeFileSync(temp, JSON.stringify(file, null, 2), { mode: 0o600 });
  renameSync(temp, path);
  chmodSync(path, 0o600);
}

function deriveKey(password: string, salt: Buffer): Buffer {
  return scryptSync(password, salt, KEY_BYTES, {
    N: KDF.N,
    r: KDF.r,
    p: KDF.p,
    maxmem: 128 * 1024 * 1024,
  });
}

function seal(key: Buffer, plaintext: string, aad: string): SealedSecret {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(aad, "utf8"));
  const data = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return {
    iv: iv.toString("base64"),
    tag: cipher.getAuthTag().toString("base64"),
    data: data.toString("base64"),
  };
}

function open(key: Buffer, secret: SealedSecret, aad: string): string {
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(secret.iv, "base64"));
    decipher.setAAD(Buffer.from(aad, "utf8"));
    decipher.setAuthTag(Buffer.from(secret.tag, "base64"));
    return Buffer.concat([
      decipher.update(Buffer.from(secret.data, "base64")),
      decipher.final(),
    ]).toString("utf8");
  } catch {
    throw new VaultError(401, "Vault 无法解密。");
  }
}

function normalizeQuota(input?: Partial<ConnectionQuota>, base = DEFAULT_QUOTA): ConnectionQuota {
  const number = (value: unknown, fallback: number) =>
    typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : fallback;
  return {
    storageGB: number(input?.storageGB, base.storageGB),
    classA: Math.round(number(input?.classA, base.classA)),
    classB: Math.round(number(input?.classB, base.classB)),
  };
}

export function accountKeyOf(endpoint: string, accountId?: string): string {
  const id = accountId?.trim().toLowerCase();
  try {
    const host = new URL(endpoint).host.toLowerCase();
    // R2's public endpoint encodes the account in the host. For custom or local
    // S3 endpoints the accountId field is not authoritative, so group by host.
    const r2Account = host.match(/^([0-9a-f]{32})\.r2\.cloudflarestorage\.com$/);
    if (r2Account) return r2Account[1];
    return host;
  } catch {
    return id || endpoint.trim().toLowerCase();
  }
}

function normalizeQuotaPolicy(input?: Partial<QuotaPolicy>, base = DEFAULT_QUOTA_POLICY): QuotaPolicy {
  const bool = (value: unknown, fallback: boolean) =>
    typeof value === "boolean" ? value : fallback;
  const percent = (value: unknown, fallback: number) => {
    const number = typeof value === "number" ? value : Number(value);
    return Number.isFinite(number) ? Math.min(100, Math.max(1, Math.round(number))) : fallback;
  };
  const warningPercent = percent(input?.warningPercent, base.warningPercent);
  const hardPercent = Math.max(
    warningPercent,
    percent(input?.hardPercent, base.hardPercent),
  );
  return {
    blockUploads: bool(input?.blockUploads, base.blockUploads),
    blockCopies: bool(input?.blockCopies, base.blockCopies),
    blockDownloads: bool(input?.blockDownloads, base.blockDownloads),
    blockLists: bool(input?.blockLists, base.blockLists),
    blockOnStorage: bool(input?.blockOnStorage, base.blockOnStorage),
    blockOnClassA: bool(input?.blockOnClassA, base.blockOnClassA),
    blockOnClassB: bool(input?.blockOnClassB, base.blockOnClassB),
    warningPercent,
    hardPercent,
    unknownUsage:
      input?.unknownUsage === "block"
        ? "block"
        : input?.unknownUsage === "allow"
          ? "allow"
          : base.unknownUsage,
  };
}

export function getQuotaPolicy(): QuotaPolicy {
  return normalizeQuotaPolicy(readVault()?.quotaPolicy);
}

export function updateQuotaPolicy(input: Partial<QuotaPolicy>): QuotaPolicy {
  requireKey();
  const file = readVault();
  if (!file) throw new VaultError(428, "先创建主密码。");
  file.quotaPolicy = normalizeQuotaPolicy(input, getQuotaPolicy());
  writeVault(file);
  return file.quotaPolicy;
}

function publicConnection(connection: StoredConnection): PublicConnection {
  return {
    id: connection.id,
    name: connection.name,
    accountId: connection.accountId,
    accountKey: accountKeyOf(connection.endpoint, connection.accountId),
    accountLabel: connection.accountLabel,
    endpoint: connection.endpoint,
    region: connection.region,
    bucket: connection.bucket,
    quota: normalizeQuota(connection.quota),
    hasAnalyticsToken: Boolean(connection.analyticsToken),
    publicBaseUrl: connection.publicBaseUrl,
    createdAt: connection.createdAt,
  };
}

function normalizeEndpoint(input: string) {
  return input.trim().replace(/\/+$/, "");
}

function inferAccountId(endpoint: string) {
  try {
    const host = new URL(endpoint).hostname;
    const match = host.match(/^([0-9a-f]{32})\.r2\.cloudflarestorage\.com$/i);
    return match?.[1];
  } catch {
    return undefined;
  }
}

function requireKey(): Buffer {
  if (!unlockedKey) throw new VaultError(401, "Vault 已锁定。");
  return unlockedKey;
}

export function vaultStatus() {
  const file = readVault();
  return {
    initialized: file !== null,
    unlocked: file !== null && unlockedKey !== null,
  };
}

export function isInitialized() {
  return readVault() !== null;
}

export function isUnlocked() {
  return isInitialized() && unlockedKey !== null;
}

export function listConnections(): PublicConnection[] {
  const file = readVault();
  if (!file) return [];
  return file.connections.map(publicConnection);
}

export function firstConnectionId(): string | undefined {
  return readVault()?.connections[0]?.id;
}

export function getConnection(id: string): PublicConnection | null {
  const file = readVault();
  const connection = file?.connections.find((item) => item.id === id);
  return connection ? publicConnection(connection) : null;
}

export function getAccountAnalytics(
  accountKey: string,
): { accountId?: string; token: string } | null {
  const key = requireKey();
  const file = readVault();
  const candidate = file?.connections.find(
    (connection) =>
      accountKeyOf(connection.endpoint, connection.accountId) === accountKey &&
      connection.analyticsToken,
  );
  if (!candidate?.analyticsToken) return null;
  return {
    accountId: candidate.accountId,
    token: open(key, candidate.analyticsToken, `conn:${candidate.id}:analytics`),
  };
}

export function getAnalyticsToken(id: string): string | undefined {
  const key = requireKey();
  const file = readVault();
  const connection = file?.connections.find((item) => item.id === id);
  if (!connection) throw new VaultError(404, "连接不存在。");
  if (!connection.analyticsToken) return undefined;
  return open(key, connection.analyticsToken, `conn:${connection.id}:analytics`);
}

export function getTarget(id: string): R2Target {
  const key = requireKey();
  const file = readVault();
  const connection = file?.connections.find((item) => item.id === id);
  if (!connection) throw new VaultError(404, "连接不存在。");

  return {
    endpoint: connection.endpoint,
    region: connection.region,
    accessKeyId: open(key, connection.accessKeyId, `conn:${connection.id}:access`),
    secretAccessKey: open(key, connection.secretAccessKey, `conn:${connection.id}:secret`),
    bucket: connection.bucket,
    accountId: connection.accountId,
  };
}

function normalizeAccountQuotas(file: VaultFile): boolean {
  const groups = new Map<string, StoredConnection[]>();
  for (const connection of file.connections) {
    const key = accountKeyOf(connection.endpoint, connection.accountId);
    const group = groups.get(key) ?? [];
    group.push(connection);
    groups.set(key, group);
  }

  let changed = false;
  for (const group of groups.values()) {
    const base = normalizeQuota(group[0].quota);
    for (const connection of group) {
      const current = normalizeQuota(connection.quota);
      if (
        current.storageGB !== base.storageGB ||
        current.classA !== base.classA ||
        current.classB !== base.classB
      ) {
        connection.quota = base;
        changed = true;
      }
    }
  }
  return changed;
}

export function setupVault(password: string): void {
  if (password.length < 8) throw new VaultError(400, "主密码至少 8 位。");
  if (password.length > 1024) throw new VaultError(400, "主密码过长。");
  if (readVault()) throw new VaultError(409, "Vault 已经初始化。");

  const salt = randomBytes(16);
  const key = deriveKey(password, salt);
  const verifier = seal(key, "r2lab-vault-v1", "verifier");
  const connections: StoredConnection[] = [];

  const envAccessKeyId = process.env.R2_ACCESS_KEY_ID?.trim() ?? "";
  const envSecret = process.env.R2_SECRET_ACCESS_KEY?.trim() ?? "";
  const envAccountId = process.env.R2_ACCOUNT_ID?.trim() ?? "";
  const envEndpoint = (
    process.env.R2_ENDPOINT?.trim() ||
    (envAccountId ? `https://${envAccountId}.r2.cloudflarestorage.com` : "")
  ).replace(/\/+$/, "");

  if (envAccessKeyId && envSecret && envEndpoint) {
    const id = randomUUID();
    const bucket = process.env.R2_BUCKET?.trim() || undefined;
    connections.push({
      id,
      name: bucket || "默认连接",
      accountId: envAccountId || inferAccountId(envEndpoint),
      endpoint: envEndpoint,
      region: process.env.R2_REGION?.trim() || "auto",
      bucket,
      quota: DEFAULT_QUOTA,
      accessKeyId: seal(key, envAccessKeyId, `conn:${id}:access`),
      secretAccessKey: seal(key, envSecret, `conn:${id}:secret`),
      createdAt: new Date().toISOString(),
    });
  }

  writeVault({
    version: 1,
    kdf: { name: "scrypt", salt: salt.toString("base64"), N: KDF.N, r: KDF.r, p: KDF.p },
    verifier,
    connections,
    quotaPolicy: DEFAULT_QUOTA_POLICY,
  });
  clearLedger();

  unlockedKey = key;
}

export function unlockVault(password: string): void {
  if (password.length > 1024) throw new VaultError(400, "主密码过长。");
  const file = readVault();
  if (!file) throw new VaultError(428, "先创建主密码。");

  const key = deriveKey(password, Buffer.from(file.kdf.salt, "base64"));
  try {
    const verifier = open(key, file.verifier, "verifier");
    if (verifier !== "r2lab-vault-v1") throw new Error("bad verifier");
  } catch {
    key.fill(0);
    throw new VaultError(401, "主密码不正确。");
  }

  if (normalizeAccountQuotas(file)) writeVault(file);
  if (unlockedKey) unlockedKey.fill(0);
  unlockedKey = key;
}

export function lockVault(): void {
  if (unlockedKey) unlockedKey.fill(0);
  unlockedKey = null;
}

export function addConnection(input: ConnectionInput): PublicConnection {
  const key = requireKey();
  const file = readVault();
  if (!file) throw new VaultError(428, "先创建主密码。");

  const endpoint = normalizeEndpoint(input.endpoint);
  if (!endpoint) throw new VaultError(400, "Endpoint 不能为空。");
  if (!input.accessKeyId.trim()) throw new VaultError(400, "Access Key ID 不能为空。");
  if (!input.secretAccessKey.trim()) throw new VaultError(400, "Secret Access Key 不能为空。");

  const id = randomUUID();
  const accountId = input.accountId?.trim() || inferAccountId(endpoint);
  const accountKey = accountKeyOf(endpoint, accountId);
  const sharedConnection = file.connections.find(
    (item) => accountKeyOf(item.endpoint, item.accountId) === accountKey,
  );
  const sharedQuota = sharedConnection?.quota;
  const connection: StoredConnection = {
    id,
    name: input.name?.trim() || new URL(endpoint).hostname,
    accountId,
    accountLabel: input.accountLabel?.trim() || sharedConnection?.accountLabel,
    endpoint,
    region: input.region?.trim() || "auto",
    bucket: input.bucket?.trim() || undefined,
    publicBaseUrl: input.publicBaseUrl?.trim() || undefined,
    quota:
      input.quota !== undefined
        ? normalizeQuota(input.quota, normalizeQuota(sharedQuota))
        : normalizeQuota(sharedQuota),
    analyticsToken: input.analyticsToken?.trim()
      ? seal(key, input.analyticsToken.trim(), `conn:${id}:analytics`)
      : undefined,
    accessKeyId: seal(key, input.accessKeyId.trim(), `conn:${id}:access`),
    secretAccessKey: seal(key, input.secretAccessKey.trim(), `conn:${id}:secret`),
    createdAt: new Date().toISOString(),
  };

  file.connections.push(connection);
  writeVault(file);
  return publicConnection(connection);
}

export function updateConnection(
  id: string,
  input: Partial<ConnectionInput>,
): PublicConnection {
  const key = requireKey();
  const file = readVault();
  const connection = file?.connections.find((item) => item.id === id);
  if (!file || !connection) throw new VaultError(404, "连接不存在。");

  if (input.name !== undefined) connection.name = input.name.trim() || connection.name;
  if (input.endpoint !== undefined) connection.endpoint = normalizeEndpoint(input.endpoint);
  if (input.region !== undefined) connection.region = input.region.trim() || "auto";
  if (input.accountId !== undefined) connection.accountId = input.accountId.trim() || undefined;
  if (input.bucket !== undefined) connection.bucket = input.bucket.trim() || undefined;
  if (input.publicBaseUrl !== undefined) {
    connection.publicBaseUrl = input.publicBaseUrl.trim() || undefined;
  }
  if (input.accountLabel !== undefined) {
    const accountKey = accountKeyOf(connection.endpoint, connection.accountId);
    const label = input.accountLabel.trim() || undefined;
    for (const item of file.connections) {
      if (accountKeyOf(item.endpoint, item.accountId) === accountKey) {
        item.accountLabel = label;
      }
    }
  }
  if (input.quota !== undefined) {
    const nextQuota = normalizeQuota(input.quota, normalizeQuota(connection.quota));
    if (
      nextQuota.storageGB > MAX_QUOTA.storageGB ||
      nextQuota.classA > MAX_QUOTA.classA ||
      nextQuota.classB > MAX_QUOTA.classB
    ) {
      throw new VaultError(400, FREE_QUOTA_ERROR);
    }
    const accountKey = accountKeyOf(connection.endpoint, connection.accountId);
    for (const item of file.connections) {
      if (accountKeyOf(item.endpoint, item.accountId) === accountKey) {
        item.quota = nextQuota;
      }
    }
  }
  if (input.analyticsToken !== undefined) {
    const token = input.analyticsToken.trim();
    if (token) {
      connection.analyticsToken = seal(key, token, `conn:${id}:analytics`);
    } else {
      delete connection.analyticsToken;
    }
  }
  if (input.accessKeyId) {
    connection.accessKeyId = seal(key, input.accessKeyId.trim(), `conn:${id}:access`);
  }
  if (input.secretAccessKey) {
    connection.secretAccessKey = seal(key, input.secretAccessKey.trim(), `conn:${id}:secret`);
  }

  writeVault(file);
  return publicConnection(connection);
}

export function deleteConnection(id: string): void {
  requireKey();
  const file = readVault();
  if (!file) throw new VaultError(428, "先创建主密码。");
  const next = file.connections.filter((connection) => connection.id !== id);
  if (next.length === file.connections.length) throw new VaultError(404, "连接不存在。");
  file.connections = next;
  writeVault(file);
}
