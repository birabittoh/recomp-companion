import path from "node:path";

export interface Config {
  publicUrl: string;
  port: number;
  host: string;
  dataDir: string;
  packsDir: string;
  pwaDir: string;
  discordClientId: string;
  discordClientSecret: string;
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
}

const num = (v: string | undefined, d: number): number => {
  if (v === undefined || v === "") return d;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : d;
};
const flag = (v: string | undefined): boolean => v === "1" || v === "true";

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const port = num(env.RCOMP_PORT, 8787);
  const bucket = env.RCOMP_S3_BUCKET ?? "";
  const driver = env.RCOMP_BLOB_DRIVER || (bucket ? "s3" : "fs");
  if (driver !== "fs" && driver !== "s3") throw new Error(`bad RCOMP_BLOB_DRIVER: ${driver}`);
  if (driver === "s3" && !bucket) throw new Error("RCOMP_S3_BUCKET is required for the s3 driver");
  return {
    publicUrl: (env.RCOMP_PUBLIC_URL || `http://localhost:${port}`).replace(/\/+$/, ""),
    port,
    host: env.RCOMP_HOST || "0.0.0.0",
    dataDir: path.resolve(env.RCOMP_DATA_DIR || "./data"),
    packsDir: path.resolve(env.RCOMP_PACKS_DIR || "../packs"),
    pwaDir: env.RCOMP_PWA_DIR ? path.resolve(env.RCOMP_PWA_DIR) : "",
    discordClientId: env.RCOMP_DISCORD_CLIENT_ID ?? "",
    discordClientSecret: env.RCOMP_DISCORD_CLIENT_SECRET ?? "",
    sessionSecret: env.RCOMP_SESSION_SECRET ?? "",
    devLogin: flag(env.RCOMP_DEV_LOGIN),
    trustProxy: flag(env.RCOMP_TRUST_PROXY),
    shotMaxBytes: num(env.RCOMP_SHOT_MAX_BYTES, 160 * 1024),
    shotMaxUiBytes: num(env.RCOMP_SHOT_MAX_UI_BYTES, 200 * 1024),
    shotMaxDim: num(env.RCOMP_SHOT_MAX_DIM, 1280),
    shotMaxAuto: num(env.RCOMP_SHOT_MAX_AUTO, 12),
    shotMaxManual: num(env.RCOMP_SHOT_MAX_MANUAL, 12),
    shotUserBytes: num(env.RCOMP_SHOT_USER_BYTES, 8 * 1024 * 1024),
    shotClientDim: num(env.RCOMP_SHOT_CLIENT_DIM, 960),
    shotClientBytes: num(env.RCOMP_SHOT_CLIENT_BYTES, 120 * 1024),
    shotRatePerMin: 6,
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
  };
}
