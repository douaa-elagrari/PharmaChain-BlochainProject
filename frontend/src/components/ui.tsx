import { useEffect, useRef, useState, type ReactNode } from "react";
import { Html5Qrcode } from "html5-qrcode";
import {
  BatchStatus, EventKind, IS_LOCAL, ROLE_LABEL, ShipmentStatus, fmtDateTime, short, timeAgo,
  type Batch, type CustodyEvent, type RoleName,
} from "../lib/chain";
import { useBlock, useDirectory, useToasts, useWallet } from "../lib/state";

// ───────────── Small icons (inline SVG, no dependency) ─────────────
const paths: Record<string, string> = {
  shield: "M12 2l8 3v6c0 5-3.4 9.4-8 11-4.6-1.6-8-6-8-11V5l8-3z",
  check: "M5 12l4 4L19 6",
  x: "M6 6l12 12M18 6L6 18",
  alert: "M12 8v5m0 3h.01M10.3 3.9L2.4 18a2 2 0 001.7 3h15.8a2 2 0 001.7-3L13.7 3.9a2 2 0 00-3.4 0z",
  box: "M21 8l-9-5-9 5v8l9 5 9-5V8zM3 8l9 5 9-5M12 13v8",
  truck: "M3 6h11v9H3zM14 9h4l3 3v3h-7M7 18a2 2 0 100-4 2 2 0 000 4zm10 0a2 2 0 100-4 2 2 0 000 4z",
  inbox: "M4 13h4l2 3h4l2-3h4M4 13l2-8h12l2 8v6H4v-6z",
  factory: "M3 21V10l6 4V10l6 4V4h6v17H3z",
  pill: "M10.5 3.5a5 5 0 017 7l-7 7a5 5 0 01-7-7l7-7zM7 7l10 10",
  scan: "M4 8V5a1 1 0 011-1h3M16 4h3a1 1 0 011 1v3M20 16v3a1 1 0 01-1 1h-3M8 20H5a1 1 0 01-1-1v-3M7 12h10",
  users: "M16 19v-1a4 4 0 00-4-4H6a4 4 0 00-4 4v1M9 10a3 3 0 100-6 3 3 0 000 6zm13 9v-1a4 4 0 00-3-3.9M16 4.1a3 3 0 010 5.8",
  flag: "M5 21V4m0 0h11l-2 4 2 4H5",
  home: "M3 11l9-7 9 7v9a1 1 0 01-1 1h-5v-6H9v6H4a1 1 0 01-1-1v-9z",
  list: "M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01",
  qr: "M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h2v2h-2zM18 18h2v2h-2zM14 18h2M18 14h2",
  file: "M14 3H6a1 1 0 00-1 1v16a1 1 0 001 1h12a1 1 0 001-1V8l-5-5zM14 3v5h5",
  link: "M10 14a4 4 0 005.7 0l3-3a4 4 0 00-5.7-5.7l-1 1M14 10a4 4 0 00-5.7 0l-3 3a4 4 0 005.7 5.7l1-1",
  recall: "M3 12a9 9 0 109-9M3 4v5h5",
  cube: "M12 2l9 5v10l-9 5-9-5V7l9-5zM12 22V12M21 7l-9 5-9-5",
  wallet: "M3 7a2 2 0 012-2h13v4M3 7v10a2 2 0 002 2h15V9H5a2 2 0 01-2-2zm14 7h.01",
  camera: "M3 8a2 2 0 012-2h2l2-2h6l2 2h2a2 2 0 012 2v10a2 2 0 01-2 2H5a2 2 0 01-2-2V8zM12 17a4 4 0 100-8 4 4 0 000 8z",
  upload: "M12 16V4m0 0l-4 4m4-4l4 4M4 16v3a1 1 0 001 1h14a1 1 0 001-1v-3",
  download: "M12 4v12m0 0l-4-4m4 4l4-4M4 16v3a1 1 0 001 1h14a1 1 0 001-1v-3",
  print: "M6 9V3h12v6M6 18H4a1 1 0 01-1-1v-6a1 1 0 011-1h16a1 1 0 011 1v6a1 1 0 01-1 1h-2M7 14h10v7H7z",
};
export function Icon({ name, size = 18, className }: { name: keyof typeof paths | string; size?: number; className?: string }) {
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d={paths[name] ?? paths.box} />
    </svg>
  );
}

// ───────────── Batch status ─────────────
export type BatchState = "active" | "expiring" | "expired" | "recalled";
export function batchState(b: Batch, now: number): BatchState {
  if (b.status === BatchStatus.Recalled) return "recalled";
  if (now >= b.expiresAt) return "expired";
  if (b.expiresAt - now < 30 * 86400) return "expiring";
  return "active";
}
const STATE_LABEL: Record<BatchState, string> = { active: "Active", expiring: "Expiring soon", expired: "Expired", recalled: "Recalled" };
export function BatchBadge({ batch }: { batch: Batch }) {
  const { now } = useBlock();
  const s = batchState(batch, now || Date.now() / 1000);
  return <span className={`badge badge-${s}`}>{STATE_LABEL[s]}</span>;
}

const SHIP_LABEL = ["—", "In transit", "Accepted", "Rejected", "Cancelled"];
const SHIP_CLASS = ["", "expiring", "active", "recalled", "muted"];
export function ShipmentBadge({ status }: { status: ShipmentStatus }) {
  return <span className={`badge badge-${SHIP_CLASS[status]}`}>{SHIP_LABEL[status]}</span>;
}

export function RoleBadge({ role }: { role: RoleName }) {
  return <span className={`role role-${role.toLowerCase()}`}>{ROLE_LABEL[role]}</span>;
}

/** Shows a participant's registered name instead of a raw address. */
export function Party({ address, showRole = false }: { address?: string; showRole?: boolean }) {
  const lookup = useDirectory();
  const { push } = useToasts();
  if (!address || /^0x0+$/.test(address)) return <span className="muted">—</span>;
  const p = lookup(address);
  return (
    <span className="party" title={address} onClick={(e) => { e.stopPropagation(); navigator.clipboard?.writeText(address); push({ kind: "info", title: "Address copied", body: address }); }}>
      {p ? <strong>{p.name}</strong> : <code>{short(address)}</code>}
      {p && showRole && <RoleBadge role={p.role} />}
      {p && !p.active && <span className="badge badge-recalled">suspended</span>}
    </span>
  );
}

export function Hash({ value, n = 6 }: { value: string; n?: number }) {
  const { push } = useToasts();
  return (
    <code className="hash" title={value} onClick={() => { navigator.clipboard?.writeText(value); push({ kind: "info", title: "Copied to clipboard", body: value }); }}>
      {short(value, n)}
    </code>
  );
}

// ───────────── Layout primitives ─────────────
export function Card({ title, icon, actions, children, className = "" }: { title?: ReactNode; icon?: string; actions?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`card ${className}`}>
      {(title || actions) && (
        <header className="card-head">
          <h3>{icon && <Icon name={icon} />} {title}</h3>
          {actions && <div className="card-actions">{actions}</div>}
        </header>
      )}
      {children}
    </section>
  );
}

export function Stat({ label, value, icon, tone = "teal", hint }: { label: string; value: ReactNode; icon: string; tone?: string; hint?: string }) {
  return (
    <div className={`stat stat-${tone}`}>
      <div className="stat-icon"><Icon name={icon} size={22} /></div>
      <div>
        <div className="stat-value">{value}</div>
        <div className="stat-label">{label}</div>
        {hint && <div className="stat-hint">{hint}</div>}
      </div>
    </div>
  );
}

export function Empty({ icon = "box", children }: { icon?: string; children: ReactNode }) {
  return <div className="empty"><Icon name={icon} size={32} /><p>{children}</p></div>;
}

export function PageHeader({ title, subtitle, children }: { title: string; subtitle?: ReactNode; children?: ReactNode }) {
  return (
    <div className="page-header">
      <div>
        <h1>{title}</h1>
        {subtitle && <p className="subtitle">{subtitle}</p>}
      </div>
      {children && <div className="page-header-actions">{children}</div>}
    </div>
  );
}

export function Modal({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose]);
  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className={`modal ${wide ? "modal-wide" : ""}`} onMouseDown={(e) => e.stopPropagation()}>
        <header><h3>{title}</h3><button className="icon-btn" onClick={onClose}><Icon name="x" /></button></header>
        <div className="modal-body">{children}</div>
      </div>
    </div>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      {children}
      {hint && <span className="field-hint">{hint}</span>}
    </label>
  );
}

export function RequireRole({ allowed, children }: { allowed: RoleName[]; children: ReactNode }) {
  const { role, address, isAdmin } = useWallet();
  if (allowed.includes(role) || (isAdmin && allowed.includes("ADMIN"))) return <>{children}</>;
  return (
    <div className="gate">
      <Icon name="shield" size={40} />
      <h2>Restricted area</h2>
      <p>
        This page is for <strong>{allowed.map((r) => ROLE_LABEL[r]).join(" / ")}</strong> accounts.
        {address ? <> Your current account is <RoleBadge role={role} />.</> : " No account is selected."}
      </p>
      <p className="muted">{IS_LOCAL ? "Use the account switcher at the top right to act as another participant." : "Connect a licensed wallet."}</p>
    </div>
  );
}

// ───────────── Timeline (chain of custody) ─────────────
const KIND_META: Record<EventKind, { icon: string; label: string; tone: string }> = {
  [EventKind.Registered]: { icon: "factory", label: "Batch registered", tone: "teal" },
  [EventKind.Shipped]: { icon: "truck", label: "Shipped", tone: "blue" },
  [EventKind.Received]: { icon: "check", label: "Received — custody transferred", tone: "green" },
  [EventKind.Rejected]: { icon: "x", label: "Shipment rejected", tone: "red" },
  [EventKind.Cancelled]: { icon: "x", label: "Shipment cancelled", tone: "gray" },
  [EventKind.Dispensed]: { icon: "pill", label: "Box dispensed to a patient", tone: "purple" },
  [EventKind.Recalled]: { icon: "recall", label: "BATCH RECALLED", tone: "red" },
  [EventKind.Reported]: { icon: "flag", label: "Suspicious product reported", tone: "amber" },
};

export function Timeline({ events, collapseDispensed = true }: { events: CustodyEvent[]; collapseDispensed?: boolean }) {
  const { now } = useBlock();
  // Collapse consecutive dispensations by the same pharmacy into one entry.
  const rows: (CustodyEvent & { count?: number })[] = [];
  for (const e of events) {
    const last = rows[rows.length - 1];
    if (collapseDispensed && last && e.kind === EventKind.Dispensed && last.kind === EventKind.Dispensed && last.actor === e.actor) {
      last.count = (last.count ?? 1) + 1;
      last.timestamp = e.timestamp;
    } else rows.push({ ...e });
  }
  return (
    <ol className="timeline">
      {rows.map((e, i) => {
        const m = KIND_META[e.kind];
        return (
          <li key={i} className={`tl tl-${m.tone}`}>
            <span className="tl-dot"><Icon name={m.icon} size={14} /></span>
            <div className="tl-body">
              <div className="tl-title">
                {m.label}
                {e.count && e.count > 1 && <span className="pill">×{e.count}</span>}
                {e.quantity > 0 && e.kind !== EventKind.Dispensed && <span className="pill">{e.quantity} boxes</span>}
                {e.shipmentId > 0 && <span className="pill muted">shipment #{e.shipmentId}</span>}
              </div>
              <div className="tl-parties">
                {e.kind === EventKind.Shipped && <><Party address={e.actor} showRole /> → <Party address={e.counterparty} showRole /></>}
                {e.kind === EventKind.Received && <><Party address={e.actor} showRole /> confirmed receipt from <Party address={e.counterparty} /></>}
                {e.kind === EventKind.Rejected && <><Party address={e.actor} showRole /> refused goods from <Party address={e.counterparty} /></>}
                {e.kind === EventKind.Cancelled && <><Party address={e.actor} /> withdrew shipment to <Party address={e.counterparty} /></>}
                {[EventKind.Registered, EventKind.Dispensed, EventKind.Recalled, EventKind.Reported].includes(e.kind) && <>by <Party address={e.actor} showRole /></>}
              </div>
              {e.note && <div className="tl-note">“{e.note}”</div>}
              <div className="tl-time">{fmtDateTime(e.timestamp)} · {timeAgo(e.timestamp, now || undefined)}</div>
            </div>
          </li>
        );
      })}
    </ol>
  );
}

// ───────────── Toasts ─────────────
export function Toasts() {
  const { toasts, dismiss } = useToasts();
  return (
    <div className="toasts">
      {toasts.map((t) => (
        <div key={t.id} className={`toast toast-${t.kind}`}>
          <div className="toast-icon">
            {t.kind === "pending" ? <span className="spinner" /> : <Icon name={t.kind === "success" ? "check" : t.kind === "error" ? "alert" : "link"} />}
          </div>
          <div className="toast-content">
            <strong>{t.title}</strong>
            {t.body && <div>{t.body}</div>}
            {t.hash && <code className="toast-hash">tx {short(t.hash, 8)}</code>}
          </div>
          <button className="icon-btn" onClick={() => dismiss(t.id)}><Icon name="x" size={14} /></button>
        </div>
      ))}
    </div>
  );
}

// ───────────── QR scanner (camera or image upload) ─────────────
export function QRScanner({ onResult, onClose }: { onResult: (text: string) => void; onClose: () => void }) {
  const regionId = useRef(`qr-${Math.random().toString(36).slice(2)}`).current;
  const scanner = useRef<Html5Qrcode | null>(null);
  const [error, setError] = useState<string | null>(null);
  const done = useRef(false);

  useEffect(() => {
    const qr = new Html5Qrcode(regionId, { verbose: false } as any);
    scanner.current = qr;
    qr.start({ facingMode: "environment" }, { fps: 10, qrbox: { width: 240, height: 240 } }, (text) => {
      if (done.current) return;
      done.current = true;
      qr.stop().catch(() => {}).finally(() => onResult(text));
    }, () => {}).catch(() => setError("Camera unavailable — upload a photo of the QR code instead."));
    return () => {
      if (qr.isScanning) qr.stop().catch(() => {});
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const onFile = async (f?: File) => {
    if (!f || !scanner.current) return;
    try {
      if (scanner.current.isScanning) await scanner.current.stop();
      const text = await scanner.current.scanFile(f, false);
      onResult(text);
    } catch {
      setError("No QR code found in that image.");
    }
  };

  return (
    <Modal title="Scan a box QR code" onClose={onClose}>
      <div id={regionId} className="qr-region" />
      {error && <p className="warn-text">{error}</p>}
      <label className="btn btn-ghost full">
        <Icon name="upload" /> Upload QR image
        <input type="file" accept="image/*" hidden onChange={(e) => onFile(e.target.files?.[0])} />
      </label>
    </Modal>
  );
}
