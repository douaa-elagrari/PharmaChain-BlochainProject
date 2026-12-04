import { BrowserProvider, Contract, NonceManager, Wallet, ethers, type Signer } from "ethers";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  DEPLOYMENT, IS_DEPLOYED, IS_LOCAL, WALLET_RPC_URL, explainError, fetchParticipants, roleName, getContract, readProvider, reader,
  type Participant, type RoleName,
} from "./chain";

// ═════════════════════ Live block clock ═════════════════════
const BlockCtx = createContext<{ block: number; now: number; online: boolean; checked: boolean }>({ block: 0, now: 0, online: false, checked: false });

export function BlockProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState({ block: 0, now: Math.floor(Date.now() / 1000), online: false, checked: false });
  useEffect(() => {
    let alive = true;
    const tick = async () => {
      try {
        const b = await readProvider.getBlock("latest");
        if (alive && b) setState((s) => (s.block === b.number && s.online ? s : { block: b.number, now: b.timestamp, online: true, checked: true }));
      } catch {
        if (alive) setState((s) => ({ ...s, online: false, checked: true }));
      }
    };
    tick();
    const id = setInterval(tick, IS_LOCAL ? 1200 : 5000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, []);
  return <BlockCtx.Provider value={state}>{children}</BlockCtx.Provider>;
}
export const useBlock = () => useContext(BlockCtx);

/** Runs `fn` now and again on every new block. */
export function useChainQuery<T>(fn: () => Promise<T>, deps: any[] = []): { data: T | undefined; error: string | null; loading: boolean } {
  const { block } = useBlock();
  const [data, setData] = useState<T>();
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const depKey = JSON.stringify(deps);
  const lastKey = useRef(depKey);
  useEffect(() => {
    let alive = true;
    if (lastKey.current !== depKey) {
      lastKey.current = depKey;
      setLoading(true);
    }
    if (!IS_DEPLOYED) {
      setLoading(false);
      return;
    }
    fn()
      .then((d) => alive && (setData(d), setError(null)))
      .catch((e) => alive && setError(explainError(e)))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [block, depKey]);
  return { data, error, loading };
}

// ═════════════════════ Directory of participants ═════════════════════
const DirCtx = createContext<Map<string, Participant>>(new Map());
export function DirectoryProvider({ children }: { children: ReactNode }) {
  const { data } = useChainQuery(fetchParticipants);
  return <DirCtx.Provider value={data ?? new Map()}>{children}</DirCtx.Provider>;
}
export function useDirectory() {
  const dir = useContext(DirCtx);
  return useCallback((addr?: string) => (addr ? dir.get(addr.toLowerCase()) : undefined), [dir]);
}
export const useParticipants = () => useContext(DirCtx);

// ═════════════════════ Toasts ═════════════════════
export type Toast = { id: number; kind: "pending" | "success" | "error" | "info"; title: string; body?: string; hash?: string };
const ToastCtx = createContext<{
  toasts: Toast[];
  push: (t: Omit<Toast, "id">) => number;
  update: (id: number, t: Partial<Toast>) => void;
  dismiss: (id: number) => void;
}>(null as any);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const seq = useRef(0);
  const dismiss = useCallback((id: number) => setToasts((ts) => ts.filter((t) => t.id !== id)), []);
  const autoClose = useCallback((id: number, kind: Toast["kind"]) => {
    if (kind !== "pending") setTimeout(() => dismiss(id), kind === "error" ? 9000 : 6000);
  }, [dismiss]);
  const push = useCallback((t: Omit<Toast, "id">) => {
    const id = ++seq.current;
    setToasts((ts) => [...ts, { ...t, id }]);
    autoClose(id, t.kind);
    return id;
  }, [autoClose]);
  const update = useCallback((id: number, t: Partial<Toast>) => {
    setToasts((ts) => ts.map((x) => (x.id === id ? { ...x, ...t } : x)));
    if (t.kind) autoClose(id, t.kind);
  }, [autoClose]);
  return <ToastCtx.Provider value={{ toasts, push, update, dismiss }}>{children}</ToastCtx.Provider>;
}
export const useToasts = () => useContext(ToastCtx);

// ═════════════════════ Wallet / identity ═════════════════════
/** Hardhat's publicly known development keys — only valid on a local chain. */
export const DEMO_ACCOUNTS = [
  { label: "Admin", key: "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80" },
  { label: "Regulator", key: "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d" },
  { label: "Atlas Pharma Labs", key: "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a" },
  { label: "Cedar Generics", key: "0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6" },
  { label: "MedLogistics North", key: "0x47e179ec197488593b187f80a00eb0da91f1b9d0b13f8733639f19c30a34926a" },
  { label: "SouthCare Distribution", key: "0x8b3a350cf5c34c9194ca85829a2df0ec3153be0318b5e2d3348e872092edffba" },
  { label: "Pharmacie Al Amal", key: "0x92db14e403b83dfe3df233f83dfa3a0d7096f21ca9b0d6d6b8d88b2b4ec1564e" },
  { label: "Pharmacie Centrale", key: "0x4bbbf85ce3377467afe5d46f804f221813b2bb87f24d81f60f1fcdbf7cbf4356" },
  { label: "Patient / Public", key: "0xdbda1821b80551c9d65939329250298aa3472ba22feea921c0cf5d620ea67b97" },
  { label: "Sahel Pharma Distribution", key: "0x2a871d0798f97d79848a013d4936a73bf4cc922c825d33c1cf7073dff6d409c6" },
  { label: "Pharmacie Ennour", key: "0xf214f2b2cd398c806f84e317254e0f0b801d0643303237d97a22a48e01628897" },
  { label: "Pharmacie El Chifa", key: "0x701b615bbdfb9de65240bc28bd21bbc0d996645a3dd57e7b12bc2bdf6f192c82" },
];

type WalletState = {
  mode: "none" | "demo" | "metamask";
  address: string | null;
  signer: Signer | null;
  contract: Contract | null;
  profile: Participant | null;
  isAdmin: boolean;
  role: RoleName;
  demoIndex: number | null;
  connectMetaMask: () => Promise<void>;
  useDemo: (i: number) => void;
  disconnect: () => void;
  tx: (label: string, fn: (c: Contract) => Promise<any>) => Promise<any | null>;
};
const WalletCtx = createContext<WalletState>(null as any);

const STORE = "pharmachain.wallet";
const demoSigners = new Map<number, Signer>();
function demoSigner(i: number) {
  if (!demoSigners.has(i)) demoSigners.set(i, new NonceManager(new Wallet(DEMO_ACCOUNTS[i].key, readProvider)));
  return demoSigners.get(i)!;
}

export function WalletProvider({ children }: { children: ReactNode }) {
  const { block } = useBlock();
  const { push, update } = useToasts();
  const [mode, setMode] = useState<WalletState["mode"]>("none");
  const [address, setAddress] = useState<string | null>(null);
  const [signer, setSigner] = useState<Signer | null>(null);
  const [demoIndex, setDemoIndex] = useState<number | null>(null);
  const [profile, setProfile] = useState<Participant | null>(null);
  const [isAdmin, setIsAdmin] = useState(false);

  const useDemo = useCallback((i: number) => {
    const s = demoSigner(i);
    setMode("demo");
    setDemoIndex(i);
    setSigner(s);
    setAddress(new Wallet(DEMO_ACCOUNTS[i].key).address);
    localStorage.setItem(STORE, JSON.stringify({ mode: "demo", i }));
  }, []);

  const connectMetaMask = useCallback(async () => {
    const eth = (window as any).ethereum;
    if (!eth) {
      push({ kind: "error", title: "MetaMask not found", body: "Install MetaMask, or use a demo account." });
      return;
    }
    try {
      await eth.request({ method: "eth_requestAccounts" });
      const hexId = "0x" + DEPLOYMENT.chainId.toString(16);
      try {
        await eth.request({ method: "wallet_switchEthereumChain", params: [{ chainId: hexId }] });
      } catch (err: any) {
        if (err?.code === 4902 && IS_LOCAL) {
          await eth.request({
            method: "wallet_addEthereumChain",
            params: [{ chainId: hexId, chainName: "Hardhat Local", rpcUrls: [WALLET_RPC_URL], nativeCurrency: { name: "ETH", symbol: "ETH", decimals: 18 } }],
          });
        } else throw err;
      }
      const bp = new BrowserProvider(eth);
      const s = await bp.getSigner();
      setMode("metamask");
      setDemoIndex(null);
      setSigner(s);
      setAddress(await s.getAddress());
      localStorage.setItem(STORE, JSON.stringify({ mode: "metamask" }));
    } catch (e) {
      push({ kind: "error", title: "Wallet connection failed", body: explainError(e) });
    }
  }, [push]);

  const disconnect = useCallback(() => {
    setMode("none");
    setSigner(null);
    setAddress(null);
    setDemoIndex(null);
    localStorage.removeItem(STORE);
  }, []);

  // Restore last session; default to the Regulator demo account on a local chain.
  useEffect(() => {
    const saved = JSON.parse(localStorage.getItem(STORE) || "null");
    if (saved?.mode === "demo" && IS_LOCAL) useDemo(saved.i);
    else if (saved?.mode === "metamask") connectMetaMask();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const eth = (window as any).ethereum;
    if (!eth?.on || mode !== "metamask") return;
    const onAcc = () => connectMetaMask();
    eth.on("accountsChanged", onAcc);
    eth.on("chainChanged", onAcc);
    return () => {
      eth.removeListener?.("accountsChanged", onAcc);
      eth.removeListener?.("chainChanged", onAcc);
    };
  }, [mode, connectMetaMask]);

  // Identity refresh on every block (licences can change at any time).
  useEffect(() => {
    if (!address || !IS_DEPLOYED) {
      setProfile(null);
      setIsAdmin(false);
      return;
    }
    let alive = true;
    Promise.all([reader.getParticipant(address), reader.hasRole(ethers.ZeroHash, address)])
      .then(([p, admin]) => {
        if (!alive) return;
        setIsAdmin(admin);
        setProfile(p.licensedAt > 0n ? {
          address, name: p.name, location: p.location, active: p.active, licensedAt: Number(p.licensedAt),
          role: roleName(p.role),
        } : null);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [address, block]);

  const contract = useMemo(() => (signer && IS_DEPLOYED ? getContract(signer) : null), [signer]);
  const role: RoleName = profile?.active ? profile.role : isAdmin ? "ADMIN" : "PUBLIC";

  const tx = useCallback(async (label: string, fn: (c: Contract) => Promise<any>) => {
    if (!contract) {
      push({ kind: "error", title: "No account selected", body: "Pick a demo account or connect MetaMask first." });
      return null;
    }
    const id = push({ kind: "pending", title: label, body: "Waiting for signature…" });
    try {
      const sent = await fn(contract);
      update(id, { body: "Mining transaction…", hash: sent.hash });
      const rc = await sent.wait();
      update(id, { kind: "success", body: `Confirmed in block #${rc.blockNumber} · gas ${rc.gasUsed.toLocaleString()}`, hash: sent.hash });
      return rc;
    } catch (e) {
      update(id, { kind: "error", body: explainError(e) });
      return null;
    }
  }, [contract, push, update]);

  const value: WalletState = { mode, address, signer, contract, profile, isAdmin, role, demoIndex, connectMetaMask, useDemo, disconnect, tx };
  return <WalletCtx.Provider value={value}>{children}</WalletCtx.Provider>;
}
export const useWallet = () => useContext(WalletCtx);
