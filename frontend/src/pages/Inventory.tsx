import { useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  BatchStatus, ShipmentStatus, fetchBatch, fmtDate, fmtDateTime, reader, toShipment, type Batch, type Shipment,
} from "../lib/chain";
import { useBlock, useChainQuery, useParticipants, useWallet } from "../lib/state";
import { BatchBadge, Card, Empty, Field, Icon, Modal, PageHeader, Party, RequireRole, ShipmentBadge, Stat, batchState } from "../components/ui";

export default function Inventory() {
  return (
    <RequireRole allowed={["MANUFACTURER", "DISTRIBUTOR", "PHARMACY"]}>
      <InventoryInner />
    </RequireRole>
  );
}

type StockRow = { batch: Batch; held: number };

function InventoryInner() {
  const { address, profile } = useWallet();
  const { data } = useChainQuery(async () => {
    const ids: string[] = await reader.getAllBatchIds();
    const held = await Promise.all(ids.map((id) => reader.holdings(id, address)));
    const mine = ids.filter((_, i) => held[i] > 0n);
    const stock: StockRow[] = await Promise.all(mine.map(async (id) => ({ batch: (await fetchBatch(id))!, held: Number(held[ids.indexOf(id)]) })));
    const shipments: Shipment[] = (await reader.getShipmentsFor(address)).map(toShipment).reverse();
    const batchIds = [...new Set(shipments.map((s) => s.batchId))];
    const batches = new Map<string, Batch>();
    await Promise.all(batchIds.map(async (id) => batches.set(id, (await fetchBatch(id))!)));
    stock.forEach((s) => batches.set(s.batch.id, s.batch));
    return { stock, shipments, batches };
  }, [address]);

  const me = address?.toLowerCase();
  const incoming = data?.shipments.filter((s) => s.to.toLowerCase() === me && s.status === ShipmentStatus.Pending) ?? [];
  const outgoing = data?.shipments.filter((s) => s.from.toLowerCase() === me && s.status === ShipmentStatus.Pending) ?? [];
  const boxes = data?.stock.reduce((s, r) => s + r.held, 0) ?? 0;

  return (
    <div className="page">
      <PageHeader title="Stock & shipments" subtitle={<>Custody changes hands only when <strong>both</strong> the sender and the receiver sign. Acting as <strong>{profile?.name}</strong>.</>} />
      <div className="stats">
        <Stat label="Boxes in stock" value={boxes.toLocaleString()} icon="box" />
        <Stat label="Batches held" value={data?.stock.length ?? 0} icon="list" tone="gray" />
        <Stat label="Awaiting my confirmation" value={incoming.length} icon="inbox" tone="amber" />
        <Stat label="Sent, awaiting receiver" value={outgoing.length} icon="truck" tone="blue" />
      </div>

      {incoming.length > 0 && (
        <Card title="Incoming — verify at reception" icon="inbox" className="highlight">
          <div className="ship-list">
            {incoming.map((s) => <IncomingShipment key={s.id} s={s} batch={data!.batches.get(s.batchId)!} />)}
          </div>
        </Card>
      )}

      <Card title="My stock" icon="box">
        {!data?.stock.length ? <Empty>No stock on hand.</Empty> : (
          <div className="table-wrap">
            <table>
              <thead><tr><th>Product</th><th>Lot</th><th>Manufacturer</th><th>Expiry</th><th>On hand</th><th>Status</th><th /></tr></thead>
              <tbody>
                {data.stock.map((r) => <StockLine key={r.batch.id} row={r} />)}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {outgoing.length > 0 && (
        <Card title="Sent — waiting for the receiver to confirm" icon="truck">
          <div className="ship-list">{outgoing.map((s) => <OutgoingShipment key={s.id} s={s} batch={data!.batches.get(s.batchId)!} />)}</div>
        </Card>
      )}

      <Card title="Shipment history" icon="list">
        {!data?.shipments.length ? <Empty>No shipments yet.</Empty> : (
          <div className="table-wrap">
            <table>
              <thead><tr><th>#</th><th>Batch</th><th>From</th><th>To</th><th>Boxes</th><th>Sent</th><th>Status</th><th>Note</th></tr></thead>
              <tbody>
                {data.shipments.map((s) => (
                  <tr key={s.id}>
                    <td>{s.id}</td>
                    <td><code>{data.batches.get(s.batchId)?.batchNumber}</code></td>
                    <td><Party address={s.from} /></td>
                    <td><Party address={s.to} /></td>
                    <td>{s.quantity}</td>
                    <td>{fmtDateTime(s.createdAt)}</td>
                    <td><ShipmentBadge status={s.status} /></td>
                    <td className="muted small">{s.note}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}

function StockLine({ row }: { row: StockRow }) {
  const nav = useNavigate();
  const [ship, setShip] = useState(false);
  const b = row.batch;
  return (
    <tr>
      <td><strong>{b.productName}</strong></td>
      <td><code>{b.batchNumber}</code></td>
      <td><Party address={b.manufacturer} /></td>
      <td>{fmtDate(b.expiresAt)}</td>
      <td><strong>{row.held}</strong></td>
      <td><BatchBadge batch={b} /></td>
      <td className="actions">
        <button className="btn btn-ghost btn-xs" onClick={() => nav(`/verify?b=${b.id}`)}>Trace</button>
        <button className={`btn btn-xs ${b.status === BatchStatus.Recalled ? "btn-danger" : "btn-primary"}`} onClick={() => setShip(true)}>
          {b.status === BatchStatus.Recalled ? "Return to maker" : "Ship"}
        </button>
        {ship && <ShipModal row={row} onClose={() => setShip(false)} />}
      </td>
    </tr>
  );
}

function ShipModal({ row, onClose }: { row: StockRow; onClose: () => void }) {
  const { address, role, tx } = useWallet();
  const participants = useParticipants();
  const b = row.batch;
  const recalled = b.status === BatchStatus.Recalled;
  const me = address!.toLowerCase();
  const isMaker = b.manufacturer.toLowerCase() === me;

  const options = [...participants.values()].filter((p) => {
    if (!p.active || p.address.toLowerCase() === me) return false;
    if (p.address.toLowerCase() === b.manufacturer.toLowerCase()) return true; // returns are always allowed
    if (recalled) return false;
    if (role === "MANUFACTURER") return p.role === "DISTRIBUTOR";
    if (role === "DISTRIBUTOR") return p.role === "DISTRIBUTOR" || p.role === "PHARMACY";
    if (role === "PHARMACY") return p.role === "DISTRIBUTOR";
    return false;
  });
  const [to, setTo] = useState(options[0]?.address ?? "");
  const [qty, setQty] = useState(Math.min(row.held, 10));
  const [note, setNote] = useState("");

  return (
    <Modal title={`${recalled ? "Return" : "Ship"} ${b.productName} · lot ${b.batchNumber}`} onClose={onClose}>
      {recalled && <div className="verdict verdict-danger small"><Icon name="recall" /> This batch is recalled — it can only travel back to its manufacturer.</div>}
      {!options.length ? <Empty>No eligible recipient for your role{isMaker ? " (manufacturers ship to licensed distributors)" : ""}.</Empty> : (
        <form className="form" onSubmit={async (e) => {
          e.preventDefault();
          const rc = await tx(`Shipping ${qty} boxes`, (c) => c.createShipment(b.id, to, qty, note.trim()));
          if (rc) onClose();
        }}>
          <Field label="Recipient">
            <select value={to} onChange={(e) => setTo(e.target.value)}>
              {options.map((p) => (
                <option key={p.address} value={p.address}>
                  {p.name} — {p.address.toLowerCase() === b.manufacturer.toLowerCase() ? "manufacturer (return)" : p.role.toLowerCase()} · {p.location}
                </option>
              ))}
            </select>
          </Field>
          <Field label={`Boxes (you hold ${row.held})`}>
            <input type="number" min={1} max={row.held} value={qty} onChange={(e) => setQty(Number(e.target.value))} />
          </Field>
          <Field label="Transport note" hint="Vehicle, seal number, temperature logger… recorded on-chain.">
            <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Truck MA-4471 · seal #88214 · logger L-553" />
          </Field>
          <p className="muted small">The boxes leave your stock now and are held in escrow until the recipient confirms. If they reject, the boxes return to you.</p>
          <button className="btn btn-primary" disabled={!to || qty < 1 || qty > row.held}><Icon name="truck" /> Send shipment</button>
        </form>
      )}
    </Modal>
  );
}

function IncomingShipment({ s, batch }: { s: Shipment; batch: Batch }) {
  const { tx } = useWallet();
  const { now } = useBlock();
  const participants = useParticipants();
  const [note, setNote] = useState("");
  const [rejecting, setRejecting] = useState(false);
  const maker = participants.get(batch.manufacturer.toLowerCase());
  const state = batchState(batch, now);
  const checks = [
    { ok: true, label: "Batch registered on-chain" },
    { ok: !!maker?.active, label: `Manufacturer licensed (${maker?.name ?? "unknown"})` },
    { ok: state !== "recalled", label: state === "recalled" ? `Recalled: ${batch.recallReason}` : "Not recalled" },
    { ok: state !== "expired", label: `Expiry ${fmtDate(batch.expiresAt)}` },
  ];
  const allOk = checks.every((c) => c.ok);
  const isReturn = batch.manufacturer.toLowerCase() === s.to.toLowerCase();

  return (
    <div className="ship-card">
      <div className="ship-head">
        <div>
          <strong>{s.quantity} × {batch.productName}</strong>
          <div className="muted small">Lot <code>{batch.batchNumber}</code> · shipment #{s.id} from <Party address={s.from} showRole /> · {fmtDateTime(s.createdAt)}</div>
          {s.note && <div className="tl-note">“{s.note}”</div>}
        </div>
        <ShipmentBadge status={s.status} />
      </div>
      <ul className="checks">
        {checks.map((c, i) => <li key={i} className={c.ok ? "ok" : "bad"}><Icon name={c.ok ? "check" : "x"} size={14} /> {c.label}</li>)}
      </ul>
      {!allOk && !isReturn && <div className="verdict verdict-danger small"><Icon name="alert" /> Reception check failed — you should reject this shipment.</div>}
      <div className="ship-actions">
        <input value={note} onChange={(e) => setNote(e.target.value)} placeholder={rejecting ? "Reason for rejection (required)" : "Reception note: condition, temperature, seal…"} />
        {!rejecting ? (
          <>
            <button className="btn btn-primary btn-sm" onClick={() => tx(`Accepting shipment #${s.id}`, (c) => c.acceptShipment(s.id, note.trim()))}><Icon name="check" /> Confirm receipt</button>
            <button className="btn btn-ghost btn-sm" onClick={() => setRejecting(true)}>Reject…</button>
          </>
        ) : (
          <>
            <button className="btn btn-danger btn-sm" disabled={!note.trim()} onClick={() => tx(`Rejecting shipment #${s.id}`, (c) => c.rejectShipment(s.id, note.trim()))}><Icon name="x" /> Reject shipment</button>
            <button className="btn btn-ghost btn-sm" onClick={() => setRejecting(false)}>Back</button>
          </>
        )}
      </div>
    </div>
  );
}

function OutgoingShipment({ s, batch }: { s: Shipment; batch: Batch }) {
  const { tx } = useWallet();
  return (
    <div className="ship-card compact">
      <div className="ship-head">
        <div>
          <strong>{s.quantity} × {batch?.productName}</strong>
          <div className="muted small">Lot <code>{batch?.batchNumber}</code> · #{s.id} → <Party address={s.to} showRole /> · {fmtDateTime(s.createdAt)}</div>
        </div>
        <button className="btn btn-ghost btn-sm" onClick={() => tx(`Cancelling shipment #${s.id}`, (c) => c.cancelShipment(s.id))}>Cancel shipment</button>
      </div>
    </div>
  );
}
