import fs from "node:fs";
import path from "node:path";
import {
  S3Client,
  PutObjectCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  HeadBucketCommand,
  CreateBucketCommand,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import type { Config } from "./config.js";

export interface BlobStore {
  readonly kind: "fs" | "s3";
  put(key: string, data: Buffer, contentType: string): Promise<void>;
  delete(key: string): Promise<void>;
  /** Keys under a prefix. */
  list(prefix: string): Promise<string[]>;
  /** Short-lived direct URL, or null when the server must proxy the bytes. */
  signedGetUrl(key: string): Promise<string | null>;
  get(key: string): Promise<Buffer | null>;
  /** One-time startup hook (e.g. optional bucket creation). */
  init?(): Promise<void>;
}

const KEY_RE = /^(shots\/[A-Za-z0-9_-]+\/[a-z0-9_-]+\/[A-Za-z0-9_-]+(\.(jpg|webp)|\.ui\.png)|album\/[A-Za-z0-9_-]+\/[a-z0-9_-]+\/[A-Za-z0-9_-]+\.(jpg|webp)|showcase\/[A-Za-z0-9_-]+\/[a-z0-9_-]+\/[A-Za-z0-9_-]+(\.(jpg|webp|png)|\.ui\.png))$/;

export class FsBlobStore implements BlobStore {
  readonly kind = "fs" as const;
  constructor(private root: string) {
    fs.mkdirSync(root, { recursive: true });
  }
  private p(key: string): string {
    if (!KEY_RE.test(key)) throw new Error("bad blob key");
    return path.join(this.root, key);
  }
  async put(key: string, data: Buffer): Promise<void> {
    const f = this.p(key);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, data);
  }
  async delete(key: string): Promise<void> {
    fs.rmSync(this.p(key), { force: true });
  }
  async list(prefix: string): Promise<string[]> {
    const out: string[] = [];
    const walk = (dir: string, rel: string): void => {
      let ents: fs.Dirent[];
      try {
        ents = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of ents) {
        const r = rel ? `${rel}/${e.name}` : e.name;
        if (e.isDirectory()) walk(path.join(dir, e.name), r);
        else if (r.startsWith(prefix)) out.push(r);
      }
    };
    walk(this.root, "");
    return out;
  }
  async signedGetUrl(): Promise<string | null> {
    return null;
  }
  async get(key: string): Promise<Buffer | null> {
    try {
      return fs.readFileSync(this.p(key));
    } catch {
      return null;
    }
  }
}

export class S3BlobStore implements BlobStore {
  readonly kind = "s3" as const;
  private c: S3Client;
  constructor(private cfg: Config) {
    this.c = new S3Client({
      region: cfg.s3Region,
      endpoint: cfg.s3Endpoint || undefined,
      forcePathStyle: cfg.s3ForcePathStyle,
      credentials:
        cfg.s3AccessKey && cfg.s3SecretKey
          ? { accessKeyId: cfg.s3AccessKey, secretAccessKey: cfg.s3SecretKey }
          : undefined,
      // R2 and some MinIO builds reject the newer default checksums.
      requestChecksumCalculation: "WHEN_REQUIRED",
      responseChecksumValidation: "WHEN_REQUIRED",
    });
  }
  async put(key: string, data: Buffer, contentType: string): Promise<void> {
    await this.c.send(
      new PutObjectCommand({
        Bucket: this.cfg.s3Bucket,
        Key: key,
        Body: data,
        ContentType: contentType,
        CacheControl: "private, max-age=31536000, immutable",
      }),
    );
  }
  async delete(key: string): Promise<void> {
    await this.c.send(new DeleteObjectCommand({ Bucket: this.cfg.s3Bucket, Key: key }));
  }
  async list(prefix: string): Promise<string[]> {
    const out: string[] = [];
    let token: string | undefined;
    do {
      const r = await this.c.send(
        new ListObjectsV2Command({ Bucket: this.cfg.s3Bucket, Prefix: prefix, ContinuationToken: token }),
      );
      for (const o of r.Contents ?? []) if (o.Key) out.push(o.Key);
      token = r.IsTruncated ? r.NextContinuationToken : undefined;
    } while (token);
    return out;
  }
  async init(): Promise<void> {
    if (!this.cfg.s3CreateBucket) return;
    try {
      await this.c.send(new HeadBucketCommand({ Bucket: this.cfg.s3Bucket }));
    } catch {
      await this.c.send(new CreateBucketCommand({ Bucket: this.cfg.s3Bucket }));
    }
  }
  async signedGetUrl(key: string): Promise<string | null> {
    if (this.cfg.s3Proxy) return null;
    return getSignedUrl(this.c, new GetObjectCommand({ Bucket: this.cfg.s3Bucket, Key: key }), { expiresIn: 300 });
  }
  async get(key: string): Promise<Buffer | null> {
    try {
      const r = await this.c.send(new GetObjectCommand({ Bucket: this.cfg.s3Bucket, Key: key }));
      return r.Body ? Buffer.from(await r.Body.transformToByteArray()) : null;
    } catch {
      return null;
    }
  }
}

export function createBlobStore(cfg: Config): BlobStore {
  return cfg.blobDriver === "s3" ? new S3BlobStore(cfg) : new FsBlobStore(path.join(cfg.dataDir, "blobs"));
}

/** Origins the PWA must be allowed to load screenshots from (CSP img-src). */
export function blobImgOrigins(cfg: Config): string[] {
  if (cfg.blobDriver !== "s3" || cfg.s3Proxy) return [];
  const out: string[] = [];
  try {
    if (cfg.s3Endpoint) {
      const u = new URL(cfg.s3Endpoint);
      out.push(u.origin);
      if (!cfg.s3ForcePathStyle) out.push(`${u.protocol}//${cfg.s3Bucket}.${u.host}`);
    } else {
      out.push(`https://${cfg.s3Bucket}.s3.${cfg.s3Region}.amazonaws.com`, `https://s3.${cfg.s3Region}.amazonaws.com`);
    }
  } catch {
    /* bad endpoint is reported by the S3 client on first use */
  }
  return out;
}
