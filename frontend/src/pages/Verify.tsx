import { useEffect, useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { QRCodeSVG } from "qrcode.react";
import {
  BatchStatus, IS_LOCAL, ShipmentStatus, daysUntil, fetchAllBatches, fetchBatch, fmtDate, fmtDateTime, hashFile, reader,
  toEvent, toShipment, type Batch,
} from "../lib/chain";
import { getProof, packProof, parseScan, verifyUrl } from "../lib/vault";
import { useBlock, useChainQuery, useDirectory, useWallet } from "../lib/state";
import { Card, Empty, Field, Hash, Icon, Party, QRScanner, Timeline } from "../components/ui";

type SerialCheck = {
  serial: string;
  proofSource: "qr" | "vault" | "none";
  inBatch: boolean | null;
  dispensed: boolean;
  pharmacy: string;
  at: number;
};

type Verdict = { tone: "ok" | "warn" | "danger" | "info"; icon: string; title: string; lines: React.ReactNode[] };

function computeVerdict(b: Batch | null, now: number, serial: SerialCheck | null, makerActive: boolean, name: (a: string) => string): Verdict {
  if (!b)
    return {
      tone: "danger", icon: "x", title: "Not registered — likely counterfeit",
      lines: ["No licensed manufacturer has registered this batch on the ledger. Do not use or sell this product, and report it."],
    };
  if (b.status === BatchStatus.Recalled)
    return {
      tone: "danger", icon: "recall", title: "RECALLED — do not use",
      lines: [<>Reason: <strong>{b.recallReason}</strong></>, `Recalled on ${fmtDate(b.recalledAt)} by ${name(b.recalledBy)}. Return this product to your pharmacy.`],
    };
  if (serial && serial.inBatch === false)
    return {
      tone: "danger", icon: "x", title: "Serial number not in this batch — counterfeit",
      lines: [`The batch is genuine, but serial “${serial.serial}” was never issued for it. The packaging was likely copied from a real box.`],
    };
  if (now >= b.expiresAt)
    return { tone: "danger", icon: "alert", title: "Expired", lines: [`This batch expired on ${fmtDate(b.expiresAt)}. Do not use.`] };

  const lines: React.ReactNode[] = [];
  let tone: Verdict["tone"] = "ok";
  let title = serial?.inBatch ? "Authentic box" : "Authentic batch";
  lines.push(`Registered by ${name(b.manufacturer)} on ${fmtDate(b.registeredAt)} — ${b.productName}, lot ${b.batchNumber}.`);
  if (serial?.dispensed) {
    tone = "warn";
    title = "Authentic — already dispensed";
    lines.push(
      <>This exact box was dispensed by <strong>{name(serial.pharmacy)}</strong> on {fmtDateTime(serial.at)}. If that is where you got it, it's your box. If anyone else is selling it to you, it is a <strong>cloned box</strong>.</>
    );
  }
  if (serial && serial.inBatch === null) lines.push("Serial couldn't be checked (no Merkle proof available) — batch-level check only.");
  if (!makerActive) { tone = "warn"; lines.push("Warning: the manufacturer's licence is currently suspended."); }
  const d = daysUntil(b.expiresAt, now);
  if (d < 30) { tone = "warn"; lines.push(`Expires in ${d} days (${fmtDate(b.expiresAt)}).`); }
  if (b.reportCount > 0) { if (tone === "ok") tone = "warn"; lines.push(`${b.reportCount} suspicious-product report(s) were filed against this batch.`); }
  return { tone, icon: tone === "ok" ? "check" : "alert", title, lines };
}

export default function Verify() {
  const [params, setParams] = useSearchParams();
  const nav = useNavigate();
  const b = params.get("b") ?? "";
  const s = params.get("s") ?? "";
  const qrProof = useMemo(() => parseScan(`?${params}`).p ?? null, [params]);
  const [query, setQuery] = useState(b);
  const [scanning, setScanning] = useState(false);
  const [searchErr, setSearchErr] = useState<string | null>(null);
  useEffect(() => setQuery(b), [b]);

  const submit = async (text: string) => {
    setSearchErr(null);
    const t = text.trim();
    if (!t) return;
    const parsed = parseScan(t);
    if (parsed.b) {
      const next = new URLSearchParams({ b: parsed.b });
      if (parsed.s) next.set("s", parsed.s);
      if (parsed.p?.length) next.set("p", packProof(parsed.p));
      setParams(next);
      return;
    }
    // Fallback: search by lot number / product / GTIN
    const all = await fetchAllBatches();
    const hit = all.find((x) => [x.batchNumber, x.gtin].some((v) => v.toLowerCase() === t.toLowerCase()))
      ?? all.find((x) => x.productName.toLowerCase().includes(t.toLowerCase()));
    if (hit) setParams({ b: hit.id });
    else setSearchErr(`No registered batch matches “${t}”. If this number is printed on a box, the product may be counterfeit.`);
  };

  return (
    <div className="page">
      <div className="verify-hero">
        <h1><Icon name="shield" size={28} /> Verify a medicine</h1>
        <p>Scan the QR code on the box, paste the verification link, or type the lot number. No account or wallet is needed — the check runs directly against the public ledger.</p>
        <form className="search" onSubmit={(e) => { e.preventDefault(); submit(query); }}>
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Batch ID (0x…), verification link, lot number or GTIN" />
          <button type="button" className="btn btn-ghost" onClick={() => setScanning(true)}><Icon name="camera" /> Scan</button>
          <button className="btn btn-primary"><Icon name="scan" /> Verify</button>
        </form>
        {searchErr && <div className="verdict verdict-danger small"><Icon name="alert" /> {searchErr}</div>}
        <DemoShortcuts onPick={(id, serial) => { const p = new URLSearchParams({ b: id }); if (serial) p.set("s", serial); setParams(p); }} />
      </div>
      {scanning && <QRScanner onClose={() => setScanning(false)} onResult={(t) => { setScanning(false); submit(t); }} />}
      {b && <BatchReport key={b + s} batchId={b} serialParam={s} qrProof={qrProof} onSerial={(serial) => { const p = new URLSearchParams({ b }); if (serial) p.set("s", serial); setParams(p); }} onNav={nav} />}
    </div>
  );
}

function DemoShortcuts({ onPick }: { onPick: (id: string, serial?: string) => void }) {
  const { data } = useChainQuery(fetchAllBatches);
  if (!data?.length) return null;
  return (
    <div className="shortcuts">
      <span className="muted">Try:</span>
      {data.slice(0, 4).map((x) => (
        <button key={x.id} className="chip" onClick={() => onPick(x.id)}>{x.batchNumber}</button>
      ))}
      <button className="chip chip-danger" onClick={() => onPick("0x" + "f".repeat(8) + "0".repeat(56))}>fake batch</button>
    </div>
  );
}

function BatchReport({ batchId, serialParam, qrProof, onSerial, onNav }: {
  batchId: string; serialParam: string; qrProof: string[] | null; onSerial: (s: string) => void; onNav: (to: string) => void;
}) {
  const { now, block } = useBlock();
  const lookup = useDirectory();
  const name = (a: string) => lookup(a)?.name ?? a.slice(0, 10) + "…";
  const { data, loading } = useChainQuery(async () => {
    const batch = await fetchBatch(batchId);
    if (!batch) return { batch: null };
    const [history, holders, shipments] = await Promise.all([
      reader.getHistory(batchId), reader.getHolders(batchId), reader.getShipmentsForBatch(batchId),
    ]);
    return {
      batch,
      history: history.map(toEvent),
      holders: holders[0].map((a: string, i: number) => ({ address: a, amount: Number(holders[1][i]) })).filter((h: any) => h.amount > 0),
      inTransit: shipments.map(toShipment).filter((x: any) => x.status === ShipmentStatus.Pending),
    };
  }, [batchId]);

  const { data: serialCheck } = useChainQuery(async (): Promise<SerialCheck | null> => {
    if (!serialParam) return null;
    const proof = qrProof ?? getProof(batchId, serialParam);
    const res = await reader.verifySerial(batchId, serialParam, proof ?? []);
    return {
      serial: serialParam,
      proofSource: qrProof ? "qr" : proof ? "vault" : "none",
      inBatch: proof ? res[0] : res[1] ? true : null,
      dispensed: res[1], pharmacy: res[2], at: Number(res[3]),
    };
  }, [batchId, serialParam, qrProof]);

  if (loading && !data) return <div className="loading"><span className="spinner" /> Reading the ledger…</div>;
  const batch = data?.batch ?? null;
  const makerActive = batch ? lookup(batch.manufacturer)?.active ?? false : false;
  const v = computeVerdict(batch, now, serialCheck ?? null, makerActive, name);

  return (
    <div className="report">
      <div className={`verdict verdict-${v.tone}`}>
        <div className="verdict-icon"><Icon name={v.icon} size={34} /></div>
        <div>
          <h2>{v.title}</h2>
          {v.lines.map((l, i) => <p key={i}>{l}</p>)}
          <small className="muted">Checked against block #{block} · {new Date().toLocaleTimeString()}</small>
        </div>
      </div>

      {!batch ? <ReportForm batchId={batchId} /> : (
        <>
          <div className="grid-2">
            <Card title="Batch record" icon="box">
              <dl className="kv">
                <dt>Product</dt><dd><strong>{batch.productName}</strong></dd>
                <dt>Lot number</dt><dd><code>{batch.batchNumber}</code></dd>
                <dt>GTIN</dt><dd><code>{batch.gtin}</code></dd>
                <dt>Manufacturer</dt><dd><Party address={batch.manufacturer} showRole /></dd>
                <dt>Manufactured</dt><dd>{fmtDate(batch.manufacturedAt)}</dd>
                <dt>Expiry</dt><dd>{fmtDate(batch.expiresAt)}</dd>
                <dt>Boxes</dt><dd>{batch.quantity.toLocaleString()} · {batch.dispensedCount} dispensed</dd>
                <dt>Batch ID</dt><dd><Hash value={batch.id} /></dd>
                <dt>Serials root</dt><dd><Hash value={batch.serialsRoot} /> <span className="muted small">Merkle root</span></dd>
                <dt>Registered</dt><dd>{fmtDateTime(batch.registeredAt)}</dd>
              </dl>
            </Card>
            <div className="stack">
              <SerialCard batch={batch} check={serialCheck ?? null} onSerial={onSerial} />
              <DocumentCard batch={batch} />
            </div>
          </div>

          <div className="grid-2">
            <Card title="Chain of custody" icon="link">
              <Timeline events={data!.history!} />
            </Card>
            <div className="stack">
              <Card title="Where is the stock now?" icon="truck">
                {!data!.holders!.length && !data!.inTransit!.length ? <Empty>No stock left in the supply chain.</Empty> : (
                  <ul className="holders">
                    {data!.holders!.map((h: any) => (
                      <li key={h.address}>
                        <Party address={h.address} showRole />
                        <div className="bar"><span style={{ width: `${(100 * h.amount) / batch.quantity}%` }} /></div>
                        <strong>{h.amount}</strong>
                      </li>
                    ))}
                    {data!.inTransit!.map((x: any) => (
                      <li key={x.id} className="transit">
                        <span><Icon name="truck" size={14} /> In transit → <Party address={x.to} /></span>
                        <div className="bar bar-transit"><span style={{ width: `${(100 * x.quantity) / batch.quantity}%` }} /></div>
                        <strong>{x.quantity}</strong>
                      </li>
                    ))}
                  </ul>
                )}
              </Card>
              <Card title="Share this verification" icon="qr">
                <div className="share">
                  <QRCodeSVG value={verifyUrl(batch.id)} size={120} level="M" />
                  <div>
                    <p className="muted small">Anyone scanning this code sees this page, read straight from the blockchain.</p>
                    <button className="btn btn-ghost btn-sm" onClick={() => onNav(`/labels/${batch.id}`)}><Icon name="print" /> Box labels</button>
                  </div>
                </div>
              </Card>
              <ReportForm batchId={batchId} />
            </div>
          </div>
        </>
      )}
    </div>
  );
}

function SerialCard({ batch, check, onSerial }: { batch: Batch; check: SerialCheck | null; onSerial: (s: string) => void }) {
  const [serial, setSerial] = useState(check?.serial ?? "");
  return (
    <Card title="Check an individual box" icon="scan">
      <form className="inline-form" onSubmit={(e) => { e.preventDefault(); onSerial(serial.trim()); }}>
        <input value={serial} onChange={(e) => setSerial(e.target.value)} placeholder="Serial number printed on the box" />
        <button className="btn btn-primary btn-sm">Check</button>
      </form>
      {check && (
        <div className={`serial-result ${check.inBatch === false ? "bad" : check.dispensed ? "warn" : check.inBatch ? "good" : ""}`}>
          <div><span className="muted">Serial</span> <code>{check.serial}</code></div>
          <div><span className="muted">Issued for this batch</span> {check.inBatch === null ? "unknown (no proof)" : check.inBatch ? "✔ yes — Merkle proof valid" : "✘ NO"}</div>
          <div><span className="muted">Dispensed</span> {check.dispensed ? <>yes · <Party address={check.pharmacy} /> · {fmtDateTime(check.at)}</> : "not yet"}</div>
          <div className="muted small">Proof source: {check.proofSource === "qr" ? "embedded in the box QR code" : check.proofSource === "vault" ? "manufacturer serial vault" : "none"}</div>
        </div>
      )}
      {!check && <p className="muted small">Checks that the serial was issued for lot {batch.batchNumber} (Merkle proof against the on-chain root) and whether it was already sold.</p>}
    </Card>
  );
}

function DocumentCard({ batch }: { batch: Batch }) {
  const [match, setMatch] = useState<null | { ok: boolean; hash: string; name: string }>(null);
  const empty = /^0x0+$/.test(batch.docHash);
  return (
    <Card title="Certificate of Analysis" icon="file">
      {empty ? <p className="muted">No document hash was registered for this batch.</p> : (
        <>
          <p className="small">On-chain fingerprint: <Hash value={batch.docHash} /></p>
          <div className="row">
            {batch.metadataURI && <a className="btn btn-ghost btn-sm" href={batch.metadataURI} target="_blank" rel="noreferrer"><Icon name="download" /> Open document</a>}
            <label className="btn btn-ghost btn-sm">
              <Icon name="upload" /> Check a file
              <input type="file" hidden onChange={async (e) => {
                const f = e.target.files?.[0];
                if (!f) return;
                const h = await hashFile(f);
                setMatch({ ok: h.toLowerCase() === batch.docHash.toLowerCase(), hash: h, name: f.name });
                e.target.value = "";
              }} />
            </label>
          </div>
          {match && (
            <div className={`serial-result ${match.ok ? "good" : "bad"}`}>
              <strong>{match.ok ? "✔ Document is authentic and unmodified" : "✘ Document does NOT match — it was altered or is not the original"}</strong>
              <div className="small muted">{match.name} → <code>{match.hash.slice(0, 18)}…</code></div>
            </div>
          )}
        </>
      )}
    </Card>
  );
}

function ReportForm({ batchId }: { batchId: string }) {
  const { address, tx, useDemo } = useWallet();
  const [note, setNote] = useState("");
  const [sent, setSent] = useState(false);
  return (
    <Card title="Report a suspicious product" icon="flag" className="report-card">
      {sent ? <p>Thank you — your report is permanently recorded on-chain and visible to the regulator.</p> : (
        <>
          <Field label="What looks wrong?">
            <textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. packaging differs, bought from an unofficial seller, unusual taste…" />
          </Field>
          {address ? (
            <button className="btn btn-warn btn-sm" disabled={!note.trim()} onClick={async () => {
              const rc = await tx("Filing counterfeit report", (c) => c.reportSuspicious(batchId, note.trim()));
              if (rc) setSent(true);
            }}><Icon name="flag" /> Submit report</button>
          ) : IS_LOCAL ? (
            <button className="btn btn-ghost btn-sm" onClick={() => useDemo(8)}>Use the demo patient wallet to report</button>
          ) : (
            <p className="muted small">Connect a wallet (top right) to file a report.</p>
          )}
        </>
      )}
    </Card>
  );
}
