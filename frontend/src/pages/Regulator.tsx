import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { ethers } from "ethers";
import { BatchStatus, IS_LOCAL, ROLES, fetchAllBatches, fmtDate, fmtDateTime, reader, type Batch, type RoleName } from "../lib/chain";
import { DEMO_ACCOUNTS, useChainQuery, useParticipants, useWallet } from "../lib/state";
import { BatchBadge, Card, Empty, Field, Hash, Icon, Modal, PageHeader, Party, RequireRole, RoleBadge, Stat } from "../components/ui";

export default function Regulator() {
  return (
    <RequireRole allowed={["REGULATOR", "ADMIN"]}>
      <RegulatorInner />
    </RequireRole>
  );
}

function RegulatorInner() {
  const { role, tx, isAdmin: walletIsAdmin } = useWallet();
  const nav = useNavigate();
  const participants = useParticipants();
  const { data: reports } = useChainQuery(async () => {
    const list = await reader.getReports();
    return list.map((r: any, i: number) => ({ id: i, batchId: r.batchId, reporter: r.reporter, timestamp: Number(r.timestamp), note: r.note })).reverse();
  });
  const { data: batches } = useChainQuery(fetchAllBatches);
  const byId = new Map((batches ?? []).map((b) => [b.id, b]));
  const [recall, setRecall] = useState<Batch | null>(null);
  const [reason, setReason] = useState("");

  const isAdmin = role === "ADMIN" || (walletIsAdmin && role !== "REGULATOR");
  const allowedRoles: RoleName[] = isAdmin ? ["REGULATOR"] : ["MANUFACTURER", "DISTRIBUTOR", "PHARMACY"];
  const [form, setForm] = useState({ account: "", role: allowedRoles[0], name: "", location: "" });

  const suggest = () => {
    const known = new Set([...participants.keys()]);
    const free = DEMO_ACCOUNTS.map((a) => new ethers.Wallet(a.key).address).find((a) => !known.has(a.toLowerCase()));
    const extra = ethers.Wallet.createRandom().address;
    setForm((f) => ({ ...f, account: free ?? extra }));
  };

  const recalls = batches?.filter((b) => b.status === BatchStatus.Recalled) ?? [];
  const flagged = batches?.filter((b) => b.reportCount > 0 && b.status !== BatchStatus.Recalled) ?? [];

  return (
    <div className="page">
      <PageHeader title={isAdmin ? "Network administration" : "Regulator console"} subtitle={isAdmin ? "The admin can only appoint regulators — regulators license everyone else." : "License participants, investigate reports and order recalls."} />
      <div className="stats">
        <Stat label="Licensed participants" value={[...participants.values()].filter((p) => p.active).length} icon="users" />
        <Stat label="Public reports" value={reports?.length ?? 0} icon="flag" tone="amber" />
        <Stat label="Flagged, not recalled" value={flagged.length} icon="alert" tone="red" />
        <Stat label="Recalls" value={recalls.length} icon="recall" tone="gray" />
      </div>

      <div className="grid-2">
        <Card title="Participant registry" icon="users">
          <div className="table-wrap">
            <table>
              <thead><tr><th>Name</th><th>Role</th><th>Since</th><th /></tr></thead>
              <tbody>
                {[...participants.values()].map((p) => (
                  <tr key={p.address}>
                    <td><strong>{p.name}</strong><div className="muted small">{p.location} · <Hash value={p.address} n={4} /></div></td>
                    <td><RoleBadge role={p.role} /> {!p.active && <span className="badge badge-recalled">suspended</span>}</td>
                    <td className="small">{fmtDate(p.licensedAt)}</td>
                    <td className="actions">
                      {p.active && (isAdmin ? p.role === "REGULATOR" : p.role !== "REGULATOR") && (
                        <button className="btn btn-ghost btn-xs" onClick={() => tx(`Suspending ${p.name}`, (c) => c.suspendParticipant(p.address))}>Suspend</button>
                      )}
                      {!p.active && (isAdmin ? p.role === "REGULATOR" : p.role !== "REGULATOR") && (
                        <button className="btn btn-ghost btn-xs" onClick={() => tx(`Reinstating ${p.name}`, (c) => c.licenseParticipant(p.address, ROLES[p.role as keyof typeof ROLES], p.name, p.location))}>Reinstate</button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>

        <Card title={isAdmin ? "Appoint a regulator" : "Issue a licence"} icon="shield">
          <form className="form" onSubmit={async (e) => {
            e.preventDefault();
            const rc = await tx(`Licensing ${form.name}`, (c) => c.licenseParticipant(form.account.trim(), ROLES[form.role as keyof typeof ROLES], form.name.trim(), form.location.trim()));
            if (rc) setForm({ account: "", role: allowedRoles[0], name: "", location: "" });
          }}>
            <Field label="Wallet address" hint={IS_LOCAL ? <button type="button" className="link" onClick={suggest}>Use an unlicensed demo address</button> : "Paste the MetaMask address (0x…) of the organisation"}>
              <input required value={form.account} onChange={(e) => setForm({ ...form, account: e.target.value })} placeholder="0x…" />
            </Field>
            <Field label="Role">
              <select value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value as RoleName })}>
                {allowedRoles.map((r) => <option key={r} value={r}>{r[0] + r.slice(1).toLowerCase()}</option>)}
              </select>
            </Field>
            <div className="form-row">
              <Field label="Organisation name"><input required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Pharmacie Ibn Sina" /></Field>
              <Field label="Location"><input value={form.location} onChange={(e) => setForm({ ...form, location: e.target.value })} placeholder="Tlemcen" /></Field>
            </div>
            <button className="btn btn-primary" disabled={!ethers.isAddress(form.account.trim()) || !form.name.trim()}><Icon name="shield" /> Grant licence</button>
          </form>
        </Card>
      </div>

      {!isAdmin && (
        <div className="grid-2">
          <Card title="Counterfeit & quality reports" icon="flag">
            {!reports?.length ? <Empty>No reports filed.</Empty> : (
              <ul className="reports">
                {reports.map((r: any) => {
                  const b = byId.get(r.batchId);
                  return (
                    <li key={r.id} className={b ? "" : "unknown"}>
                      <div className="report-head">
                        <strong>{b ? `${b.productName} · ${b.batchNumber}` : "Unregistered batch ID"}</strong>
                        {b ? <BatchBadge batch={b} /> : <span className="badge badge-recalled">not on ledger</span>}
                      </div>
                      <p>“{r.note}”</p>
                      <div className="muted small">#{r.id} · {fmtDateTime(r.timestamp)} · reporter <Party address={r.reporter} /> {!b && <>· id <Hash value={r.batchId} n={4} /></>}</div>
                      {b && (
                        <div className="row">
                          <button className="btn btn-ghost btn-xs" onClick={() => nav(`/verify?b=${b.id}`)}>Investigate</button>
                          {b.status !== BatchStatus.Recalled && <button className="btn btn-danger btn-xs" onClick={() => { setRecall(b); setReason(""); }}>Order recall</button>}
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>
          <Card title="All batches — regulatory recall" icon="recall">
            <div className="table-wrap">
              <table>
                <thead><tr><th>Batch</th><th>Maker</th><th>Status</th><th /></tr></thead>
                <tbody>
                  {(batches ?? []).map((b) => (
                    <tr key={b.id}>
                      <td><strong>{b.productName}</strong><div className="muted small">{b.batchNumber}</div></td>
                      <td><Party address={b.manufacturer} /></td>
                      <td><BatchBadge batch={b} /></td>
                      <td className="actions">{b.status !== BatchStatus.Recalled && <button className="btn btn-danger btn-xs" onClick={() => { setRecall(b); setReason(""); }}>Recall</button>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        </div>
      )}

      {recall && (
        <Modal title={`Regulatory recall — ${recall.batchNumber}`} onClose={() => setRecall(null)}>
          <div className="verdict verdict-danger small"><Icon name="alert" /> Irreversible and immediately visible to every pharmacy and patient.</div>
          <Field label="Public reason"><textarea rows={3} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Regulatory order — confirmed falsified product in circulation" /></Field>
          <button className="btn btn-danger" disabled={!reason.trim()} onClick={async () => {
            const rc = await tx(`Recalling ${recall.batchNumber}`, (c) => c.recallBatch(recall.id, reason.trim()));
            if (rc) setRecall(null);
          }}><Icon name="recall" /> Confirm recall</button>
        </Modal>
      )}
    </div>
  );
}
