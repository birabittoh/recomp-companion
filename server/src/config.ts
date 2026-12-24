import path from "node:path";

export interface Config {
  publicUrl: string;
  /** Path of the public URL ("" at the root): the app is then mounted under it. */
  basePath: string;
  port: number;
  host: string;
  dataDir: string;
  /** Postgres URL; empty keeps the data in SQLite (dataDir/companion.db). */
  databaseUrl: string;
  /** Postgres schema to use (created if missing); empty for the server's search path. */
  databaseSchema: string;
  packsDir: string;
  pwaDir: string;
  discordClientId: string;
  discordClientSecret: string;
  /** Path of the OAuth redirect, for a host shared with something else. */
  discordCallback: string;
  sessionSecret: string;
  devLogin: boolean;
  trustProxy: boolean;
  shotMaxBytes: number;
  shotMaxUiBytes: number;
  shotMaxDim: number;
  shotMaxAuto: number;
  shotMaxManual: number;
  shotUserBytes: number;
  shotClientDim: number;
  shotClientBytes: number;
  shotRatePerMin: number;
  /** Showcase (creations): limits per user and game, and the sizes of what they hold. */
  showcaseMaxPerUser: number;
  showcaseDataMaxBytes: number;
  showcaseThumbMaxBytes: number;
  showcaseThumbMaxDim: number;
  showcasePhotoMaxBytes: number;
  showcasePhotoMaxDim: number;
  showcaseUiMaxBytes: number;
  /** A published entry whose score falls to this or below is deleted; a value >= 0 turns that off. */
  showcaseDeleteScore: number;
  albumMaxImages: number;
  albumRatePerMin: number;
  aggMinPlayers: number;
  aggTtlS: number;
  aggDefaultShare: boolean;
  pairStartPerMin: number;
  blobDriver: "fs" | "s3";
  s3Bucket: string;
  s3Region: string;
  s3Endpoint: string;
  s3ForcePathStyle: boolean;
  s3Proxy: boolean;
  s3CreateBucket: boolean;
  s3AccessKey: string;
  s3SecretKey: string;
  logLevel: string;
  /** Requests per minute (token buckets); 0 disables a budget. */
  rateIpPerMin: number;
  rateDevicePerMin: number;
  rateUserPerMin: number;
  rateUserHeavyPerMin: number;
  rateLoginPerMin: number;
  /** Failed credentials an IP may send per authFailWindowS before it gets 429s. */
  authFailMax: number;
  authFailWindowS: number;
  limiterMaxKeys: number;
  maxInflight: number;
  maxUploads: number;
  wsPerIp: number;
  headersTimeoutS: number;
  requestTimeoutS: number;
  production: boolean;
  /** Commits the image was built from: the deployment's repo and this module; empty when unknown. */
  buildApp: string;
  buildModule: string;
  allowHttp: boolean;
}

const num = (v: string | undefined, d: number): number => {
  if (v === undefined || v === "") return d;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : d;
};

/** Like num, but negative values are allowed (a score floor). */
const signedNum = (v: string | undefined, d: number): number => {
  if (v === undefined || v === "") return d;
  const n = Number(v);
  return Number.isInteger(n) ? n : d;
};
/** A short commit hash, with a + when the build had uncommitted changes. */
const commit = (v: string | undefined): string => /^([0-9a-f]{7,12})[0-9a-f]*(\+?)$/.exec(v ?? "")?.slice(1).join("") ?? "";
const flag = (v: string | undefined): boolean => v === "1" || v === "true";

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const port = num(env.RCOMP_PORT, 8787);
  const bucket = env.RCOMP_S3_BUCKET ?? "";
  const driver = env.RCOMP_BLOB_DRIVER || (bucket ? "s3" : "fs");
  if (driver !== "fs" && driver !== "s3") throw new Error(`bad RCOMP_BLOB_DRIVER: ${driver}`);
  if (driver === "s3" && !bucket) throw new Error("RCOMP_S3_BUCKET is required for the s3 driver");
  return {
    publicUrl: (env.RCOMP_PUBLIC_URL || `http://localhost:${port}`).replace(/\/+$/, ""),
    basePath: new URL(env.RCOMP_PUBLIC_URL || "http://localhost").pathname.replace(/\/+$/, ""),
    port,
    host: env.RCOMP_HOST || "0.0.0.0",
    dataDir: path.resolve(env.RCOMP_DATA_DIR || "./data"),
    databaseUrl: env.RCOMP_DATABASE_URL ?? "",
    databaseSchema: env.RCOMP_DATABASE_SCHEMA ?? "",
    packsDir: path.resolve(env.RCOMP_PACKS_DIR || "../packs"),
    pwaDir: env.RCOMP_PWA_DIR ? path.resolve(env.RCOMP_PWA_DIR) : "",
    discordClientId: env.RCOMP_DISCORD_CLIENT_ID ?? "",
    discordClientSecret: env.RCOMP_DISCORD_CLIENT_SECRET ?? "",
    discordCallback: /^\/auth\/[a-z0-9/_-]+$/.test(env.RCOMP_DISCORD_CALLBACK ?? "") ? env.RCOMP_DISCORD_CALLBACK! : "/auth/discord/callback",
    sessionSecret: env.RCOMP_SESSION_SECRET ?? "",
    devLogin: flag(env.RCOMP_DEV_LOGIN),
    trustProxy: flag(env.RCOMP_TRUST_PROXY),
    shotMaxBytes: num(env.RCOMP_SHOT_MAX_BYTES, 240 * 1024),
    shotMaxUiBytes: num(env.RCOMP_SHOT_MAX_UI_BYTES, 400 * 1024),
    shotMaxDim: num(env.RCOMP_SHOT_MAX_DIM, 1280),
    shotMaxAuto: num(env.RCOMP_SHOT_MAX_AUTO, 12),
    shotMaxManual: num(env.RCOMP_SHOT_MAX_MANUAL, 12),
    shotUserBytes: num(env.RCOMP_SHOT_USER_BYTES, 16 * 1024 * 1024),
    shotClientDim: num(env.RCOMP_SHOT_CLIENT_DIM, 1280),
    shotClientBytes: num(env.RCOMP_SHOT_CLIENT_BYTES, 200 * 1024),
    shotRatePerMin: 6,
    showcaseMaxPerUser: Math.max(1, num(env.RCOMP_SHOWCASE_MAX_PER_USER, 100)),
    showcaseDataMaxBytes: num(env.RCOMP_SHOWCASE_DATA_MAX_BYTES, 32 * 1024),
    showcaseThumbMaxBytes: num(env.RCOMP_SHOWCASE_THUMB_MAX_BYTES, 64 * 1024),
    showcaseThumbMaxDim: num(env.RCOMP_SHOWCASE_THUMB_MAX_DIM, 512),
    showcasePhotoMaxBytes: num(env.RCOMP_SHOWCASE_PHOTO_MAX_BYTES, 240 * 1024),
    showcasePhotoMaxDim: num(env.RCOMP_SHOWCASE_PHOTO_MAX_DIM, 1280),
    showcaseUiMaxBytes: num(env.RCOMP_SHOWCASE_UI_MAX_BYTES, 400 * 1024),
    showcaseDeleteScore: signedNum(env.RCOMP_SHOWCASE_DELETE_SCORE, -10),
    albumMaxImages: Math.max(1, num(env.RCOMP_ALBUM_MAX_IMAGES, 64)),
    albumRatePerMin: 12,
    aggMinPlayers: Math.max(2, num(env.RCOMP_AGG_MIN_PLAYERS, 5)),
    aggTtlS: Math.max(60, num(env.RCOMP_AGG_TTL, 3600)),
    aggDefaultShare: env.RCOMP_AGG_DEFAULT_SHARE === undefined || env.RCOMP_AGG_DEFAULT_SHARE === "" ? true : flag(env.RCOMP_AGG_DEFAULT_SHARE),
    pairStartPerMin: 10,
    blobDriver: driver,
    s3Bucket: bucket,
    s3Region: env.RCOMP_S3_REGION || "auto",
    s3Endpoint: env.RCOMP_S3_ENDPOINT ?? "",
    s3ForcePathStyle: flag(env.RCOMP_S3_FORCE_PATH_STYLE),
    // Proxying keeps an internal S3 private; presigned URLs need a bucket phones can reach.
    s3Proxy: env.RCOMP_S3_PROXY === undefined || env.RCOMP_S3_PROXY === "" ? true : flag(env.RCOMP_S3_PROXY),
    s3CreateBucket: flag(env.RCOMP_S3_CREATE_BUCKET),
    s3AccessKey: env.RCOMP_S3_ACCESS_KEY ?? "",
    s3SecretKey: env.RCOMP_S3_SECRET_KEY ?? "",
    logLevel: env.RCOMP_LOG_LEVEL || "info",
    // The game pings every 3 s and syncs every 15 s; the PWA polls every 3 s. These leave wide margins.
    rateIpPerMin: num(env.RCOMP_RATE_IP_PER_MIN, 1200),
    rateDevicePerMin: num(env.RCOMP_RATE_DEVICE_PER_MIN, 120),
    rateUserPerMin: num(env.RCOMP_RATE_USER_PER_MIN, 600),
    rateUserHeavyPerMin: num(env.RCOMP_RATE_USER_HEAVY_PER_MIN, 120),
    rateLoginPerMin: num(env.RCOMP_RATE_LOGIN_PER_MIN, 20),
    authFailMax: num(env.RCOMP_AUTH_FAIL_MAX, 20),
    authFailWindowS: Math.max(1, num(env.RCOMP_AUTH_FAIL_WINDOW, 600)),
    limiterMaxKeys: Math.max(100, num(env.RCOMP_LIMITER_MAX_KEYS, 50_000)),
    maxInflight: num(env.RCOMP_MAX_INFLIGHT, 256),
    maxUploads: num(env.RCOMP_MAX_UPLOADS, 8),
    wsPerIp: num(env.RCOMP_WS_PER_IP, 16),
    headersTimeoutS: Math.max(1, num(env.RCOMP_HEADERS_TIMEOUT, 15)),
    requestTimeoutS: Math.max(1, num(env.RCOMP_REQUEST_TIMEOUT, 30)),
    production: env.NODE_ENV === "production",
    buildApp: commit(env.RCOMP_BUILD_APP),
    buildModule: commit(env.RCOMP_BUILD_MODULE),
    allowHttp: flag(env.RCOMP_ALLOW_HTTP),
  };
}

/** Settings that must not reach the public internet; returns one message per problem. */
export function productionProblems(cfg: Config): string[] {
  if (!cfg.production) return [];
  const out: string[] = [];
  if (cfg.devLogin) out.push("RCOMP_DEV_LOGIN is on");
  // Empty is fine: a random secret is generated and kept in the data dir.
  if (cfg.sessionSecret && (cfg.sessionSecret.length < 32 || /^(change.?me|secret|test.?secret|dev)$/i.test(cfg.sessionSecret)))
    out.push("RCOMP_SESSION_SECRET is shorter than 32 characters or a placeholder");
  if (!cfg.publicUrl.startsWith("https://") && !cfg.allowHttp) out.push("RCOMP_PUBLIC_URL is not https (set RCOMP_ALLOW_HTTP=1 to allow)");
  return out;
}

export function describeLimits(cfg: Config): string {
  return [
    `per IP ${cfg.rateIpPerMin}/min`, `device ${cfg.rateDevicePerMin}/min`, `user ${cfg.rateUserPerMin}/min (heavy ${cfg.rateUserHeavyPerMin})`,
    `login ${cfg.rateLoginPerMin}/min`, `auth failures ${cfg.authFailMax}/${cfg.authFailWindowS}s`, `in flight ${cfg.maxInflight}`,
    `uploads ${cfg.maxUploads}`, `sockets per IP ${cfg.wsPerIp}`, `timeouts ${cfg.headersTimeoutS}s/${cfg.requestTimeoutS}s`,
    `trust proxy ${cfg.trustProxy ? "on" : "off"}`,
  ].join(", ");
}
