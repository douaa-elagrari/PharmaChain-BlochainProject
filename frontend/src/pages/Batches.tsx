import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { fetchAllBatches, fmtDate } from "../lib/chain";
import { useBlock, useChainQuery, useDirectory } from "../lib/state";
import { BatchBadge, Card, Empty, Hash, PageHeader, Party, batchState, type BatchState } from "../components/ui";

const FILTERS: (BatchState | "all")[] = ["all", "active", "expiring", "recalled", "expired"];

export default function Batches() {
  const nav = useNavigate();
  const { now } = useBlock();
  const lookup = useDirectory();
  const { data, loading } = useChainQuery(fetchAllBatches);
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState<(typeof FILTERS)[number]>("all");

  const rows = useMemo(() => (data ?? []).filter((b) => {
    if (filter !== "all" && batchState(b, now) !== filter) return false;
    const hay = `${b.productName} ${b.batchNumber} ${b.gtin} ${lookup(b.manufacturer)?.name ?? ""} ${b.id}`.toLowerCase();
    return hay.includes(q.toLowerCase());
  }), [data, filter, q, now, lookup]);

  const counts = useMemo(() => {
    const c: Record<string, number> = { all: data?.length ?? 0 };
    for (const b of data ?? []) c[batchState(b, now)] = (c[batchState(b, now)] ?? 0) + 1;
    return c;
  }, [data, now]);

  return (
    <div className="page">
      <PageHeader title="Batch explorer" subtitle="Every batch ever registered on the ledger. Public, read-only, and impossible to delete." />
      <Card>
        <div className="toolbar">
          <input className="search-input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search product, lot, GTIN, manufacturer…" />
          <div className="tabs">
            {FILTERS.map((f) => (
              <button key={f} className={`tab ${filter === f ? "active" : ""}`} onClick={() => setFilter(f)}>
                {f === "all" ? "All" : f[0].toUpperCase() + f.slice(1)} <span className="count">{counts[f] ?? 0}</span>
              </button>
            ))}
          </div>
        </div>
        {loading && !data ? <div className="loading"><span className="spinner" /> Loading…</div> : !rows.length ? <Empty>No batches match.</Empty> : (
          <div className="table-wrap">
            <table className="clickable">
              <thead><tr><th>Product</th><th>Lot</th><th>Manufacturer</th><th>Expiry</th><th>Boxes</th><th>Reports</th><th>Status</th><th>Batch ID</th></tr></thead>
              <tbody>
                {rows.map((b) => (
                  <tr key={b.id} onClick={() => nav(`/verify?b=${b.id}`)}>
                    <td><strong>{b.productName}</strong><div className="muted small">GTIN {b.gtin}</div></td>
                    <td><code>{b.batchNumber}</code></td>
                    <td><Party address={b.manufacturer} /></td>
                    <td>{fmtDate(b.expiresAt)}</td>
                    <td>{b.quantity.toLocaleString()}<div className="muted small">{b.dispensedCount} dispensed</div></td>
                    <td>{b.reportCount > 0 ? <span className="badge badge-expiring">{b.reportCount}</span> : <span className="muted">0</span>}</td>
                    <td><BatchBadge batch={b} /></td>
                    <td onClick={(e) => e.stopPropagation()}><Hash value={b.id} n={4} /></td>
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
