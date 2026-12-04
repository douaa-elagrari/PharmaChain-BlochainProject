/**
 * Serial vault — the manufacturer's off-chain serialisation data.
 *
 * Only the Merkle ROOT of a batch's serial numbers lives on-chain. The full
 * list (and the tree needed to build proofs) stays with the manufacturer and
 * is printed into each box's QR code as a compact proof. In this demo the
 * vault is the seed file + the browser's localStorage, and every label QR
 * embeds its own proof, so verification works on any device without it.
 */
import { StandardMerkleTree } from "@openzeppelin/merkle-tree";
import { ethers } from "ethers";
import localSeed from "../contracts/seed-serials.json";
import { DEPLOYMENT, IS_LOCAL } from "./chain";

// Serials of the demo batches seeded by scripts/seed.js, one file per network.
const PUBLIC_SEEDS = import.meta.glob("../contracts/seed-serials.*.json", { eager: true, import: "default" }) as Record<string, unknown>;
const seed = (IS_LOCAL ? localSeed : PUBLIC_SEEDS[`../contracts/seed-serials.${DEPLOYMENT.network}.json`] ?? {}) as Record<string, unknown>;

type Entry = { batchNumber: string; serials: string[]; tree: any };
const KEY = `pharmachain.vault.${DEPLOYMENT.address}`;
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

function load(): Record<string, Entry> {
  try {
    return { ...(seed as Record<string, Entry>), ...JSON.parse(localStorage.getItem(KEY) || "{}") };
  } catch {
    return { ...(seed as Record<string, Entry>) };
  }
}

const treeCache = new Map<string, StandardMerkleTree<[string]>>();

export function generateSerials(prefix: string, count: number): string[] {
  const set = new Set<string>();
  const bytes = new Uint8Array(10);
  while (set.size < count) {
    crypto.getRandomValues(bytes);
    let s = "";
    for (const b of bytes) s += ALPHABET[b % ALPHABET.length];
    set.add(`${prefix}-${s}`);
  }
  return [...set];
}

export function buildTree(serials: string[]) {
  return StandardMerkleTree.of(serials.map((s) => [s] as [string]), ["string"]);
}

export function saveBatch(batchId: string, batchNumber: string, serials: string[], tree: StandardMerkleTree<[string]>) {
  const local = JSON.parse(localStorage.getItem(KEY) || "{}");
  local[batchId.toLowerCase()] = { batchNumber, serials, tree: tree.dump() };
  try {
    localStorage.setItem(KEY, JSON.stringify(local));
  } catch {
    // quota exceeded for very large batches: keep the download as the source of truth
  }
  treeCache.set(batchId.toLowerCase(), tree);
}

function entry(batchId: string): Entry | undefined {
  const all = load();
  return all[batchId] ?? all[batchId.toLowerCase()];
}

export function getSerials(batchId: string): string[] | null {
  return entry(batchId)?.serials ?? null;
}

function getTree(batchId: string) {
  const k = batchId.toLowerCase();
  if (treeCache.has(k)) return treeCache.get(k)!;
  const e = entry(batchId);
  if (!e) return null;
  const t = StandardMerkleTree.load(e.tree) as StandardMerkleTree<[string]>;
  treeCache.set(k, t);
  return t;
}

export function getProof(batchId: string, serial: string): string[] | null {
  const t = getTree(batchId);
  if (!t) return null;
  for (const [i, v] of t.entries()) if (v[0] === serial) return t.getProof(i);
  return null;
}

// ───────────── QR payloads ─────────────
/**
 * Proof hashes are packed as raw bytes in URL-safe base64 (≈35% shorter than hex),
 * so the QR code stays small enough to scan reliably.
 */
export function packProof(proof: string[]) {
  const bytes = ethers.getBytes(ethers.concat(proof));
  return ethers.encodeBase64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
export function unpackProof(s: string | null): string[] | null {
  if (!s) return null;
  // Older links used dot-separated hex.
  if (/^[0-9a-fA-F.]+$/.test(s) && s.replace(/\./g, "").length % 64 === 0) {
    return s.split(".").filter(Boolean).map((h) => "0x" + h);
  }
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4);
  const hex = ethers.hexlify(ethers.decodeBase64(b64)).slice(2);
  const out: string[] = [];
  for (let i = 0; i + 64 <= hex.length; i += 64) out.push("0x" + hex.slice(i, i + 64));
  return out;
}

/**
 * Base address printed into QR codes. When the app is opened as "localhost",
 * that name would point to the phone itself, so the laptop's Wi-Fi address is used instead.
 */
export function publicOrigin() {
  const env = import.meta.env.VITE_PUBLIC_URL as string | undefined;
  if (env) return env.replace(/\/$/, "");
  const isLoopback = ["localhost", "127.0.0.1", "[::1]"].includes(window.location.hostname);
  return isLoopback && __LAN_ORIGIN__ ? __LAN_ORIGIN__ : window.location.origin;
}
export const qrReachableFromPhone = () => !["localhost", "127.0.0.1", "[::1]"].some((h) => publicOrigin().includes(h));

export function verifyUrl(batchId: string, serial?: string, proof?: string[] | null) {
  const params = new URLSearchParams({ b: batchId });
  if (serial) params.set("s", serial);
  if (proof && proof.length) params.set("p", packProof(proof));
  return `${publicOrigin()}/#/verify?${params}`;
}

/** Accepts a full verify URL, a "#/verify?…" fragment or a bare batch id. */
export function parseScan(text: string): { b?: string; s?: string; p?: string[] | null } {
  const t = text.trim();
  if (/^0x[0-9a-fA-F]{64}$/.test(t)) return { b: t };
  const q = t.includes("?") ? t.slice(t.indexOf("?") + 1) : t;
  const params = new URLSearchParams(q);
  return { b: params.get("b") ?? undefined, s: params.get("s") ?? undefined, p: unpackProof(params.get("p")) };
}
