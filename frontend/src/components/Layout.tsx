import { useEffect, useRef, useState, type ReactNode } from "react";
import { NavLink, useLocation } from "react-router-dom";
import { DEPLOYMENT, IS_LOCAL, ROLE_LABEL, short, type RoleName } from "../lib/chain";
import { DEMO_ACCOUNTS, useBlock, useWallet } from "../lib/state";
import { Icon, RoleBadge } from "./ui";

type NavItem = { to: string; label: string; icon: string; roles?: RoleName[] };
const NAV: NavItem[] = [
  { to: "/", label: "Overview", icon: "home" },
  { to: "/verify", label: "Verify a medicine", icon: "shield" },
  { to: "/batches", label: "Batch explorer", icon: "list" },
  { to: "/manufacture", label: "Register batch", icon: "factory", roles: ["MANUFACTURER"] },
  { to: "/inventory", label: "Stock & shipments", icon: "truck", roles: ["MANUFACTURER", "DISTRIBUTOR", "PHARMACY"] },
  { to: "/dispense", label: "Dispense", icon: "pill", roles: ["PHARMACY"] },
  { to: "/regulator", label: "Regulator console", icon: "users", roles: ["REGULATOR", "ADMIN"] },
];

function AccountSwitcher() {
  const { address, role, profile, mode, demoIndex, useDemo, connectMetaMask, disconnect } = useWallet();
  /** Opens MetaMask's account picker; the accountsChanged listener then reloads the profile. */
  const switchMetaMaskAccount = async () => {
    try {
      await (window as any).ethereum?.request({ method: "wallet_requestPermissions", params: [{ eth_accounts: {} }] });
      await connectMetaMask();
    } catch {
      /* user closed the picker */
    }
  };
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const close = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, []);

  return (
    <div className="switcher" ref={ref}>
      <button className="switcher-btn" onClick={() => setOpen((o) => !o)}>
        <span className={`avatar avatar-${role.toLowerCase()}`}>{(profile?.name ?? (address ? "?" : "·"))[0]}</span>
        <span className="switcher-text">
          <strong>{profile?.name ?? (role === "ADMIN" ? "Network admin" : address ? "Unlicensed wallet" : "Not connected")}</strong>
          <small>{address ? `${ROLE_LABEL[role]} · ${short(address)}` : "Public visitor"}</small>
        </span>
        <span className="chev">▾</span>
      </button>
      {open && (
        <div className="switcher-menu">
          {IS_LOCAL && (
            <>
              <div className="menu-label">Demo accounts (local chain)</div>
              {DEMO_ACCOUNTS.map((a, i) => (
                <button key={i} className={`menu-item ${mode === "demo" && demoIndex === i ? "active" : ""}`} onClick={() => { useDemo(i); setOpen(false); }}>
                  <span>{a.label}</span>
                  <small>#{i}</small>
                </button>
              ))}
              <div className="menu-sep" />
            </>
          )}
          {mode === "metamask" && (
            <button className="menu-item" onClick={() => { switchMetaMaskAccount(); setOpen(false); }}>
              <span><Icon name="users" size={14} /> Switch MetaMask account…</span>
            </button>
          )}
          <button className="menu-item" onClick={() => { connectMetaMask(); setOpen(false); }}>
            <span><Icon name="wallet" size={14} /> {mode === "metamask" ? "Reconnect MetaMask" : "Connect MetaMask"}</span>
          </button>
          {address && <button className="menu-item danger" onClick={() => { disconnect(); setOpen(false); }}>Disconnect (public mode)</button>}
        </div>
      )}
    </div>
  );
}

export function Layout({ children }: { children: ReactNode }) {
  const { role, isAdmin } = useWallet();
  const { block, online } = useBlock();
  const loc = useLocation();
  const [menu, setMenu] = useState(false);
  useEffect(() => setMenu(false), [loc.pathname]);

  return (
    <div className="app">
      <aside className={`sidebar ${menu ? "open" : ""}`}>
        <div className="brand">
          <div className="brand-logo"><Icon name="shield" size={22} /></div>
          <div>
            <div className="brand-name">PharmaChain</div>
            <div className="brand-tag">Medicine authenticity ledger</div>
          </div>
        </div>
        <nav>
          {NAV.filter((n) => !n.roles || n.roles.includes(role) || (isAdmin && n.roles.includes("ADMIN"))).map((n) => (
            <NavLink key={n.to} to={n.to} end={n.to === "/"} className={({ isActive }) => `nav-item ${isActive ? "active" : ""}`}>
              <Icon name={n.icon} /> {n.label}
            </NavLink>
          ))}
        </nav>
        <div className="sidebar-foot">
          <div className={`net ${online ? "on" : "off"}`}>
            <span className="net-dot" />
            {online ? <>{DEPLOYMENT.network} · block #{block}</> : "Chain offline"}
          </div>
          <div className="contract-addr" title={DEPLOYMENT.address}>Contract {short(DEPLOYMENT.address, 5)}</div>
        </div>
      </aside>
      <div className="main">
        <header className="topbar">
          <button className="icon-btn burger" onClick={() => setMenu((m) => !m)}><Icon name="list" /></button>
          <div className="topbar-role">Acting as <RoleBadge role={role} /></div>
          <AccountSwitcher />
        </header>
        <main className="content">{children}</main>
      </div>
    </div>
  );
}
