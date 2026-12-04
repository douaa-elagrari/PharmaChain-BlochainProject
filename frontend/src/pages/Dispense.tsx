import { useState } from "react";
import {
  BatchStatus, DEPLOYMENT, fetchBatch, fmtDateTime, iface, readProvider, reader, timeAgo, type Batch,
} from "../lib/chain";
import { getProof, getSerials, parseScan } from "../lib/vault";
import { useBlock, useChainQuery, useWallet } from "../lib/state";
import { BatchBadge, Card, Empty, Icon, PageHeader, Party, QRScanner, RequireRole, Stat } from "../components/ui";

export default function Dispense() {
  return (
    <RequireRole allowed={["PHARMACY"]}>
      <DispenseInner />
    </RequireRole>
  );
}

type Check = {
  batch: Batch | null;
  serial: string;
  proof: string[] | null;
  inBatch: boolean;
  dispensed: boolean;
  by: string;
  at: number;
  held: number;
};

function DispenseInner() {
  const { address, profile, tx } = useWallet();
  const { now } = useBlock();
  const [input, setInput] = useState("");
  const [batchSel, setBatchSel] = useState("");
  const [check, setCheck] = useState<Check | null>(null);
  const [scan, setScan] = useState(false);
  const [lastOk, setLastOk] = useState<string | null>(null);

  const { data: stock } = useChainQuery(async () => {
    const ids: string[] = await reader.getAllBatchIds();
    const held = await Promise.all(ids.map((id) => reader.holdings(id, address)));
    const rows = await Promise.all(ids.map(async (id, i) => (held[i] > 0n ? { batch: (await fetchBatch(id))!, held: Number(held[i]) } : null)));
    return rows.filter(Boolean) as { batch: Batch; held: number }[];
  }, [address]);

  const { data: log } = useChainQuery(async () => {
    const filter = { address: DEPLOYMENT.address, topics: [iface.getEvent("SerialDispensed")!.topicHash, null, null, "0x" + address!.slice(2).toLowerCase().padStart(64, "0")], fromBlock: DEPLOYMENT.deployBlock };
    const logs = await readProvider.getLogs(filter);
    return Promise.all(logs.slice(-12).reverse().map(async (l) => {
      const ev = iface.parseLog(l)!;
      const b = await fetchBatch(ev.args.batchId);
      const blk = await readProvider.getBlock(l.blockNumber);
      return { batch: b, ts: blk!.timestamp, hash: l.transactionHash, serialHash: ev.args.serialHash as string };
    }));
  }, [address]);

  const runCheck = async (batchId: string, serial: string, qrProof?: string[] | null, keepOk = false) => {
    if (!keepOk) setLastOk(null);
    const batch = await fetchBatch(batchId);
    const proof = qrProof ?? getProof(batchId, serial);
    const [inBatch, dispensed, by, at] = batch ? await reader.verifySerial(batchId, serial, proof ?? []) : [false, false, "", 0n];
    const held = batch ? Number(await reader.holdings(batchId, address)) : 0;
    setCheck({ batch, serial, proof, inBatch, dispensed, by, at: Number(at), held });
  };

  const onScan = (text: string) => {
    const p = parseScan(text);
    if (p.b && p.s) runCheck(p.b, p.s, p.p);
    else if (p.b) setBatchSel(p.b);
  };

  const pickFromShelf = () => {
    const id = batchSel || stock?.[0]?.batch.id;
    if (!id) return;
    const serials = getSerials(id);
    if (!serials?.length) return;
    const serial = serials[Math.floor(Math.random() * serials.length)];
    setBatchSel(id);
    setInput(serial);
    runCheck(id, serial);
  };

  const doDispense = async () => {
    if (!check?.batch || !check.proof) return;
    const rc = await tx(`Dispensing ${check.serial}`, (c) => c.dispense(check.batch!.id, check.serial, check.proof));
    if (rc) {
      setLastOk(check.serial);
      runCheck(check.batch.id, check.serial, check.proof, true);
    }
  };

  const verdict = (() => {
    if (!check) return null;
    if (!check.batch) return { tone: "danger", title: "Unknown batch — do not dispense", body: "This batch isn't registered by any licensed manufacturer." };
    if (check.batch.status === BatchStatus.Recalled) return { tone: "danger", title: "Recalled batch — do not dispense", body: check.batch.recallReason };
    if (now >= check.batch.expiresAt) return { tone: "danger", title: "Expired — do not dispense", body: "" };
    if (!check.proof) return { tone: "warn", title: "No proof for this serial", body: "Scan the box's QR code — it carries the Merkle proof." };
    if (!check.inBatch) return { tone: "danger", title: "Serial not issued for this batch — COUNTERFEIT", body: "Quarantine the box and report it." };
    if (check.dispensed && lastOk === check.serial)
      return { tone: "ok", title: "Dispensed ✔ — handed to the patient", body: `Recorded on-chain on ${fmtDateTime(check.at)}. This serial can never be sold again.` };
    if (check.dispensed)
      return { tone: "danger", title: "CLONE DETECTED — this serial was already dispensed", body: `First dispensed on ${fmtDateTime(check.at)}. Quarantine this box and report it.` };
    if (check.held === 0) return { tone: "warn", title: "Genuine box, but not in your recorded stock", body: "You can only dispense boxes whose custody was transferred to you." };
    return { tone: "ok", title: "Genuine, unsold box — OK to dispense", body: `${check.batch.productName} · lot ${check.batch.batchNumber}` };
  })();

  return (
    <div className="page">
      <PageHeader title="Dispense to patient" subtitle={<>Each serial can be sold exactly once across the whole network. <strong>{profile?.name}</strong></>} />
      <div className="stats">
        <Stat label="Boxes on my shelves" value={stock?.reduce((s, r) => s + r.held, 0) ?? 0} icon="box" />
        <Stat label="Dispensed by me (recent)" value={log?.length ?? 0} icon="pill" tone="purple" />
      </div>
      <div className="grid-2">
        <Card title="Scan a box" icon="scan">
          <div className="form">
            <button className="btn btn-primary btn-lg full" onClick={() => setScan(true)}><Icon name="camera" /> Scan box QR code</button>
            <div className="or">or enter manually</div>
            <select value={batchSel} onChange={(e) => setBatchSel(e.target.value)}>
              <option value="">— choose a batch from your stock —</option>
              {stock?.map((r) => <option key={r.batch.id} value={r.batch.id}>{r.batch.productName} · {r.batch.batchNumber} ({r.held} on hand)</option>)}
            </select>
            <div className="inline-form">
              <input value={input} onChange={(e) => setInput(e.target.value)} placeholder="Serial number, e.g. PCM-7KQ2M9XH4C" />
              <button className="btn btn-ghost btn-sm" disabled={!batchSel || !input.trim()} onClick={() => runCheck(batchSel, input.trim())}>Check</button>
            </div>
            <button className="btn btn-ghost btn-sm" disabled={!stock?.length} onClick={pickFromShelf}><Icon name="box" /> Demo: pick a random box from the shelf</button>
          </div>
        </Card>

        <Card title="Result" icon="shield">
          {!check || !verdict ? <Empty icon="scan">Scan or enter a box to check it.</Empty> : (
            <>
              <div className={`verdict verdict-${verdict.tone}`}>
                <div className="verdict-icon"><Icon name={verdict.tone === "ok" ? "check" : "alert"} size={30} /></div>
                <div><h2>{verdict.title}</h2>{verdict.body && <p>{verdict.body}</p>}</div>
              </div>
              <dl className="kv compact">
                <dt>Serial</dt><dd><code>{check.serial}</code></dd>
                {check.batch && <><dt>Batch</dt><dd>{check.batch.productName} · <code>{check.batch.batchNumber}</code> <BatchBadge batch={check.batch} /></dd></>}
                <dt>Merkle proof</dt><dd>{check.proof ? `${check.proof.length} hashes · ${check.inBatch ? "valid" : "INVALID"}` : "missing"}</dd>
                {check.dispensed && <><dt>Dispensed by</dt><dd><Party address={check.by} /></dd></>}
              </dl>
              {verdict.tone === "ok" && !check.dispensed && <button className="btn btn-primary btn-lg full" onClick={doDispense}><Icon name="pill" /> Dispense this box</button>}
              {lastOk === check.serial && (
                <button className="btn btn-ghost full" onClick={() => runCheck(check.batch!.id, check.serial, check.proof)}>
                  Demo: scan the same box again (simulates a cloned QR)
                </button>
              )}
            </>
          )}
        </Card>
      </div>

      <Card title="My recent dispensations" icon="pill">
        {!log?.length ? <Empty>Nothing dispensed yet.</Empty> : (
          <ul className="mini-list">
            {log.map((l) => (
              <li key={l.hash}>
                <div><strong>{l.batch?.productName}</strong><small>Lot {l.batch?.batchNumber} · serial hash <code>{l.serialHash.slice(0, 12)}…</code></small></div>
                <span className="muted small">{timeAgo(l.ts, now)}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>
      {scan && <QRScanner onClose={() => setScan(false)} onResult={(t) => { setScan(false); onScan(t); }} />}
    </div>
  );
}
