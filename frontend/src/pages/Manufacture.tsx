import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { ethers } from "ethers";
import { BatchStatus, fetchBatch, fmtDate, hashFile, reader, type Batch } from "../lib/chain";
import { buildTree, generateSerials, saveBatch } from "../lib/vault";
import { useChainQuery, useWallet } from "../lib/state";
import { BatchBadge, Card, Empty, Field, Hash, Icon, Modal, PageHeader, RequireRole } from "../components/ui";

const today = () => new Date().toISOString().slice(0, 10);
const plusYears = (y: number) => { const d = new Date(); d.setFullYear(d.getFullYear() + y); return d.toISOString().slice(0, 10); };
const toTs = (d: string) => Math.floor(new Date(d + "T00:00:00Z").getTime() / 1000);

export default function Manufacture() {
  return (
    <RequireRole allowed={["MANUFACTURER"]}>
      <ManufactureInner />
    </RequireRole>
  );
}

function ManufactureInner() {
  const { address, profile, tx } = useWallet();
  const nav = useNavigate();
  const [form, setForm] = useState({
    productName: "", gtin: "", batchNumber: "", manufacturedAt: today(), expiresAt: plusYears(2),
    quantity: 500, prefix: "", metadataURI: "",
  });
  const [doc, setDoc] = useState<{ name: string; hash: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ id: string; serials: string[]; root: string } | null>(null);
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setForm((f) => ({ ...f, [k]: k === "quantity" ? Number(e.target.value) : e.target.value }));

  const prefix = (form.prefix || form.batchNumber || "SN").toUpperCase().replace(/[^A-Z0-9-]/g, "");
  const depth = Math.ceil(Math.log2(Math.max(2, form.quantity)));
  const naiveGas = form.quantity * 22_100;

  const fillExample = () => {
    const n = Math.floor(Math.random() * 900 + 100);
    setForm((f) => ({ ...f, productName: "Metformin 850 mg — 30 tablets", gtin: "06130005000010", batchNumber: `MET-26E${n}`, quantity: 300, prefix: "MET" }));
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      // 1. Serialise: random, non-guessable serials (as required by EU FMD-style schemes)
      const serials = generateSerials(prefix, form.quantity);
      // 2. Commit all serials with a single 32-byte Merkle root
      const tree = buildTree(serials);
      const id = await reader.computeBatchId(address, form.gtin, form.batchNumber);
      const rc = await tx(`Registering lot ${form.batchNumber}`, (c) =>
        c.registerBatch({
          productName: form.productName.trim(),
          gtin: form.gtin.trim(),
          batchNumber: form.batchNumber.trim(),
          manufacturedAt: toTs(form.manufacturedAt),
          expiresAt: toTs(form.expiresAt),
          quantity: form.quantity,
          serialsRoot: tree.root,
          docHash: doc?.hash ?? ethers.ZeroHash,
          metadataURI: form.metadataURI.trim(),
        })
      );
      if (rc) {
        saveBatch(id, form.batchNumber, serials, tree);
        setDone({ id, serials, root: tree.root });
      }
    } finally {
      setBusy(false);
    }
  };

  const download = () => {
    if (!done) return;
    const blob = new Blob([JSON.stringify({ batchId: done.id, merkleRoot: done.root, serials: done.serials }, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${form.batchNumber}-serials.json`;
    a.click();
  };

  return (
    <div className="page">
      <PageHeader title="Register a batch" subtitle={<>Signed by <strong>{profile?.name}</strong>. The batch record becomes permanent and publicly verifiable.</>}>
        <button className="btn btn-ghost" onClick={fillExample}>Fill example</button>
      </PageHeader>

      <div className="grid-2 grid-wide-left">
        <Card title="Batch details" icon="factory">
          <form className="form" onSubmit={submit}>
            <Field label="Product name & strength"><input required value={form.productName} onChange={set("productName")} placeholder="Paracetamol 500 mg — 20 tablets" /></Field>
            <div className="form-row">
              <Field label="GTIN (product code)"><input required value={form.gtin} onChange={set("gtin")} placeholder="06130001000014" /></Field>
              <Field label="Batch / lot number"><input required value={form.batchNumber} onChange={set("batchNumber")} placeholder="PCM-26A015" /></Field>
            </div>
            <div className="form-row">
              <Field label="Manufacturing date"><input type="date" required value={form.manufacturedAt} onChange={set("manufacturedAt")} /></Field>
              <Field label="Expiry date"><input type="date" required value={form.expiresAt} onChange={set("expiresAt")} /></Field>
            </div>
            <div className="form-row">
              <Field label="Number of boxes" hint="Each box gets a unique random serial."><input type="number" min={1} max={100000} required value={form.quantity} onChange={set("quantity")} /></Field>
              <Field label="Serial prefix" hint={`e.g. ${prefix}-7KQ2M9XH4C`}><input value={form.prefix} onChange={set("prefix")} placeholder={prefix} /></Field>
            </div>
            <Field label="Certificate of Analysis" hint="The file never leaves your computer — only its keccak-256 fingerprint is stored on-chain.">
              <label className="dropzone">
                <Icon name="upload" />
                {doc ? <span><strong>{doc.name}</strong> <code>{doc.hash.slice(0, 14)}…</code></span> : <span>Choose a file (PDF, image…)</span>}
                <input type="file" hidden onChange={async (e) => { const f = e.target.files?.[0]; if (f) setDoc({ name: f.name, hash: await hashFile(f) }); }} />
              </label>
            </Field>
            <Field label="Document URL (optional)" hint="Where verifiers can download the certificate, e.g. ipfs://… or https://…"><input value={form.metadataURI} onChange={set("metadataURI")} placeholder="ipfs://bafy…" /></Field>
            <button className="btn btn-primary btn-lg" disabled={busy}>{busy ? <><span className="spinner" /> Building Merkle tree & signing…</> : <><Icon name="cube" /> Register batch on-chain</>}</button>
          </form>
        </Card>

        <div className="stack">
          <Card title="How serials are committed" icon="cube">
            <div className="merkle-viz">
              <div className="mk-root">root</div>
              <div className="mk-row"><span>h</span><span>h</span></div>
              <div className="mk-row"><span>h</span><span>h</span><span>h</span><span>h</span></div>
              <div className="mk-row leaves">{Array.from({ length: 8 }, (_, i) => <span key={i}>SN</span>)}</div>
            </div>
            <dl className="kv compact">
              <dt>Serials</dt><dd>{form.quantity.toLocaleString()}</dd>
              <dt>Stored on-chain</dt><dd>1 × 32-byte root</dd>
              <dt>Proof per box</dt><dd>{depth} hashes (fits in the QR)</dd>
              <dt>Storage gas saved</dt><dd>≈ {(naiveGas / 1e6).toFixed(1)} M gas vs. one slot per serial</dd>
            </dl>
          </Card>
          {done && (
            <Card title="Batch registered" icon="check" className="success-card">
              <p>Batch ID <Hash value={done.id} /></p>
              <p>Merkle root <Hash value={done.root} /></p>
              <div className="row wrap">
                <button className="btn btn-primary btn-sm" onClick={() => nav(`/labels/${done.id}`)}><Icon name="print" /> Print QR labels</button>
                <button className="btn btn-ghost btn-sm" onClick={download}><Icon name="download" /> Serial list (JSON)</button>
                <button className="btn btn-ghost btn-sm" onClick={() => nav(`/verify?b=${done.id}`)}>Public page</button>
                <button className="btn btn-ghost btn-sm" onClick={() => nav(`/inventory`)}><Icon name="truck" /> Ship it</button>
              </div>
            </Card>
          )}
        </div>
      </div>

      <MyBatches />
    </div>
  );
}

function MyBatches() {
  const { address, tx } = useWallet();
  const nav = useNavigate();
  const [recall, setRecall] = useState<Batch | null>(null);
  const [reason, setReason] = useState("");
  const { data } = useChainQuery(async () => {
    const ids: string[] = await reader.getBatchesByManufacturer(address);
    const list = await Promise.all(ids.map(async (id) => ({ batch: (await fetchBatch(id))!, held: Number(await reader.holdings(id, address)) })));
    return list.reverse();
  }, [address]);
  const totals = useMemo(() => ({ boxes: data?.reduce((s, x) => s + x.batch.quantity, 0) ?? 0 }), [data]);

  return (
    <Card title={`My batches (${data?.length ?? 0} · ${totals.boxes.toLocaleString()} boxes)`} icon="box">
      {!data?.length ? <Empty>You haven't registered any batch yet.</Empty> : (
        <div className="table-wrap">
          <table>
            <thead><tr><th>Product</th><th>Lot</th><th>Expiry</th><th>In my stock</th><th>Dispensed</th><th>Status</th><th /></tr></thead>
            <tbody>
              {data.map(({ batch: b, held }) => (
                <tr key={b.id}>
                  <td><strong>{b.productName}</strong></td>
                  <td><code>{b.batchNumber}</code></td>
                  <td>{fmtDate(b.expiresAt)}</td>
                  <td>{held} / {b.quantity}</td>
                  <td>{b.dispensedCount}</td>
                  <td><BatchBadge batch={b} /></td>
                  <td className="actions">
                    <button className="btn btn-ghost btn-xs" onClick={() => nav(`/verify?b=${b.id}`)}>View</button>
                    <button className="btn btn-ghost btn-xs" onClick={() => nav(`/labels/${b.id}`)}>Labels</button>
                    {b.status !== BatchStatus.Recalled && <button className="btn btn-danger btn-xs" onClick={() => { setRecall(b); setReason(""); }}>Recall</button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {recall && (
        <Modal title={`Recall lot ${recall.batchNumber}`} onClose={() => setRecall(null)}>
          <div className="verdict verdict-danger small"><Icon name="alert" /> A recall is <strong>irreversible</strong>. Every pharmacy and patient checking this batch will see it immediately, forward shipping and dispensing are blocked, and holders can only return stock to you.</div>
          <Field label="Reason (public)"><textarea rows={3} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Out-of-specification impurity levels found in stability testing" /></Field>
          <button className="btn btn-danger" disabled={!reason.trim()} onClick={async () => {
            const rc = await tx(`Recalling ${recall.batchNumber}`, (c) => c.recallBatch(recall.id, reason.trim()));
            if (rc) setRecall(null);
          }}><Icon name="recall" /> Confirm recall</button>
        </Modal>
      )}
    </Card>
  );
}
