import { Contract, Interface, JsonRpcProvider, ethers, type ContractRunner } from "ethers";
import localDeployment from "../contracts/deployment.json";

/**
 * Which deployment to use. The laptop demo (localhost / Wi-Fi address) uses deployment.json, the local chain.
 * A hosted copy (Vercel, Netlify…) uses deployment.sepolia.json, the public testnet, because it can't reach a laptop.
 * VITE_DEPLOYMENT=local|sepolia forces one or the other.
 */
const PUBLIC_DEPLOYMENTS = import.meta.glob("../contracts/deployment.*.json", { eager: true, import: "default" }) as Record<string, unknown>;
const HOST = window.location.hostname;
const ON_LAPTOP = ["localhost", "127.0.0.1", "[::1]"].includes(HOST) || /^(10|192\.168|172\.(1[6-9]|2\d|3[01]))\./.test(HOST);
const WANTED: string = import.meta.env.VITE_DEPLOYMENT || (ON_LAPTOP ? "local" : "sepolia");
const deployment = (WANTED !== "local" && PUBLIC_DEPLOYMENTS[`../contracts/deployment.${WANTED}.json`]) || localDeployment;

export type Deployment = {
  network: string;
  chainId: number;
  address: string;
  deployBlock: number;
  rpcUrl?: string;
  abi: any[];
};

export const DEPLOYMENT = deployment as unknown as Deployment;
export const IS_DEPLOYED = !!DEPLOYMENT.address;
export const IS_LOCAL = DEPLOYMENT.chainId === 31337;
/** Local chain: go through the dev-server proxy (works from phones too). Testnet: a public RPC. */
export const RPC_URL: string =
  import.meta.env.VITE_RPC_URL || (IS_LOCAL ? `${window.location.origin}/rpc` : DEPLOYMENT.rpcUrl || "http://127.0.0.1:8545");
/** What MetaMask should use for the local chain (MetaMask runs on the laptop, so direct access is fine). */
export const WALLET_RPC_URL: string = import.meta.env.VITE_RPC_URL || DEPLOYMENT.rpcUrl || "http://127.0.0.1:8545";
export const iface = new Interface(DEPLOYMENT.abi ?? []);

/** Read-only provider: lets anyone (patients included) verify without a wallet. */
export const readProvider = new JsonRpcProvider(RPC_URL, DEPLOYMENT.chainId, { staticNetwork: true });
readProvider.pollingInterval = IS_LOCAL ? 1000 : 4000;

export function getContract(runner: ContractRunner = readProvider) {
  return new Contract(DEPLOYMENT.address, DEPLOYMENT.abi, runner);
}
export const reader = IS_DEPLOYED ? getContract() : (null as unknown as Contract);

// ───────────── Roles ─────────────
export const ROLES = {
  REGULATOR: ethers.id("REGULATOR_ROLE"),
  MANUFACTURER: ethers.id("MANUFACTURER_ROLE"),
  DISTRIBUTOR: ethers.id("DISTRIBUTOR_ROLE"),
  PHARMACY: ethers.id("PHARMACY_ROLE"),
} as const;
export type RoleName = keyof typeof ROLES | "ADMIN" | "PUBLIC";

export function roleName(hash: string): RoleName {
  for (const [k, v] of Object.entries(ROLES)) if (v === hash) return k as RoleName;
  return "PUBLIC";
}
export const ROLE_LABEL: Record<RoleName, string> = {
  ADMIN: "Admin",
  REGULATOR: "Regulator",
  MANUFACTURER: "Manufacturer",
  DISTRIBUTOR: "Distributor",
  PHARMACY: "Pharmacy",
  PUBLIC: "Public",
};

// ───────────── Types (mirroring the Solidity structs) ─────────────
export enum BatchStatus { None, Active, Recalled }
export enum ShipmentStatus { None, Pending, Accepted, Rejected, Cancelled }
export enum EventKind { Registered, Shipped, Received, Rejected, Cancelled, Dispensed, Recalled, Reported }

export type Participant = { address: string; name: string; location: string; role: RoleName; active: boolean; licensedAt: number };

export type Batch = {
  id: string;
  productName: string;
  gtin: string;
  batchNumber: string;
  manufacturer: string;
  manufacturedAt: number;
  expiresAt: number;
  registeredAt: number;
  quantity: number;
  dispensedCount: number;
  serialsRoot: string;
  docHash: string;
  metadataURI: string;
  status: BatchStatus;
  recallReason: string;
  recalledBy: string;
  recalledAt: number;
  reportCount: number;
};

export type Shipment = {
  id: number;
  batchId: string;
  from: string;
  to: string;
  quantity: number;
  status: ShipmentStatus;
  createdAt: number;
  resolvedAt: number;
  note: string;
};

export type CustodyEvent = {
  kind: EventKind;
  actor: string;
  counterparty: string;
  quantity: number;
  timestamp: number;
  shipmentId: number;
  note: string;
};

export type Report = { id: number; batchId: string; reporter: string; timestamp: number; note: string };

const n = (v: any) => Number(v);

export function toBatch(r: any): Batch {
  return {
    id: r.id, productName: r.productName, gtin: r.gtin, batchNumber: r.batchNumber, manufacturer: r.manufacturer,
    manufacturedAt: n(r.manufacturedAt), expiresAt: n(r.expiresAt), registeredAt: n(r.registeredAt),
    quantity: n(r.quantity), dispensedCount: n(r.dispensedCount), serialsRoot: r.serialsRoot, docHash: r.docHash,
    metadataURI: r.metadataURI, status: n(r.status), recallReason: r.recallReason, recalledBy: r.recalledBy,
    recalledAt: n(r.recalledAt), reportCount: n(r.reportCount),
  };
}
export function toShipment(r: any): Shipment {
  return {
    id: n(r.id), batchId: r.batchId, from: r.from, to: r.to, quantity: n(r.quantity), status: n(r.status),
    createdAt: n(r.createdAt), resolvedAt: n(r.resolvedAt), note: r.note,
  };
}
export function toEvent(r: any): CustodyEvent {
  return {
    kind: n(r.kind), actor: r.actor, counterparty: r.counterparty, quantity: n(r.quantity),
    timestamp: n(r.timestamp), shipmentId: n(r.shipmentId), note: r.note,
  };
}
export function toParticipant(address: string, r: any): Participant {
  return { address, name: r.name, location: r.location, role: roleName(r.role), active: r.active, licensedAt: n(r.licensedAt) };
}

// ───────────── Data access ─────────────
export async function fetchBatch(id: string): Promise<Batch | null> {
  if (!/^0x[0-9a-fA-F]{64}$/.test(id)) return null;
  const b = toBatch(await reader.getBatch(id));
  return b.status === BatchStatus.None ? null : b;
}

export async function fetchAllBatches(): Promise<Batch[]> {
  const ids: string[] = await reader.getAllBatchIds();
  const list = await Promise.all(ids.map((id) => reader.getBatch(id)));
  return list.map(toBatch).reverse();
}

export async function fetchParticipants(): Promise<Map<string, Participant>> {
  const [accounts, profiles] = await reader.getParticipants();
  const map = new Map<string, Participant>();
  accounts.forEach((a: string, i: number) => map.set(a.toLowerCase(), toParticipant(a, profiles[i])));
  return map;
}

export async function chainNow(): Promise<number> {
  const block = await readProvider.getBlock("latest");
  return block?.timestamp ?? Math.floor(Date.now() / 1000);
}

// ───────────── Formatting ─────────────
export const short = (a?: string, n = 4) => (a ? `${a.slice(0, 2 + n)}…${a.slice(-n)}` : "");
export const fmtDate = (ts: number) =>
  ts ? new Date(ts * 1000).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" }) : "—";
export const fmtDateTime = (ts: number) =>
  ts ? new Date(ts * 1000).toLocaleString(undefined, { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "—";
export function timeAgo(ts: number, now = Date.now() / 1000) {
  const d = Math.max(0, now - ts);
  if (d < 60) return `${Math.floor(d)}s ago`;
  if (d < 3600) return `${Math.floor(d / 60)}m ago`;
  if (d < 86400) return `${Math.floor(d / 3600)}h ago`;
  return `${Math.floor(d / 86400)}d ago`;
}
export const daysUntil = (ts: number, now: number) => Math.floor((ts - now) / 86400);

// ───────────── Errors ─────────────
const ERROR_TEXT: Record<string, string> = {
  InvalidRole: "That role does not exist.",
  InvalidAddress: "Invalid or inactive address.",
  EmptyField: "A required field is empty.",
  InvalidDates: "Dates are inconsistent (expiry must be in the future and after manufacture).",
  InvalidQuantity: "Quantity must be greater than zero.",
  BatchAlreadyExists: "You already registered this batch number for this product.",
  UnknownBatch: "This batch is not registered on-chain.",
  BatchIsRecalled: "This batch has been recalled — it can only be returned to its manufacturer.",
  BatchIsExpired: "This batch has expired.",
  AlreadyRecalled: "This batch is already recalled.",
  NotAuthorized: "Your account is not allowed to do this.",
  InsufficientHoldings: "You don't hold enough boxes of this batch.",
  InvalidRecipient: "This recipient is not allowed on this route (check licence and supply-chain rules).",
  UnknownShipment: "Shipment not found.",
  ShipmentNotPending: "This shipment is no longer pending.",
  InvalidSerialProof: "This serial number is NOT part of the batch — possible counterfeit.",
  SerialAlreadyDispensed: "This serial was already dispensed — possible cloned box!",
  AccessControlUnauthorizedAccount: "Your account doesn't have the required role.",
  AdminCannotHoldLicence: "This address is the network admin. The admin may not also hold a licence (conflict of interest): use a different wallet.",
};

export function explainError(e: any): string {
  const data = e?.data ?? e?.info?.error?.data ?? e?.error?.data;
  try {
    if (data) {
      const parsed = iface.parseError(typeof data === "string" ? data : data.data);
      if (parsed) return ERROR_TEXT[parsed.name] ?? parsed.name;
    }
  } catch {
    /* fall through */
  }
  if (e?.revert?.name) return ERROR_TEXT[e.revert.name] ?? e.revert.name;
  if (e?.code === "ACTION_REJECTED") return "Transaction rejected in wallet.";
  const msg: string = e?.shortMessage || e?.reason || e?.message || String(e);
  for (const k of Object.keys(ERROR_TEXT)) if (msg.includes(k)) return ERROR_TEXT[k];
  return msg.length > 200 ? msg.slice(0, 200) + "…" : msg;
}

export async function hashFile(file: File): Promise<string> {
  const buf = new Uint8Array(await file.arrayBuffer());
  return ethers.keccak256(buf);
}
