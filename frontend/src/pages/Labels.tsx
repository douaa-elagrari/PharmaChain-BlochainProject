import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { QRCodeSVG } from "qrcode.react";
import { fetchBatch, fmtDate, type Batch } from "../lib/chain";
import { getProof, getSerials, publicOrigin, qrReachableFromPhone, verifyUrl } from "../lib/vault";

const PAGE = 24;

/** Printable sheet of box labels. Each QR embeds batch id + serial + Merkle proof. */
export default function Labels() {
  const { batchId = "" } = useParams();
  const [batch, setBatch] = useState<Batch | null | undefined>(undefined);
  const [count, setCount] = useState(PAGE);
  useEffect(() => { fetchBatch(batchId).then(setBatch).catch(() => setBatch(null)); }, [batchId]);
  const serials = getSerials(batchId);

  if (batch === undefined) return <div className="labels-page"><p>Loading…</p></div>;
  if (!batch) return <div className="labels-page"><p>Unknown batch.</p><Link to="/">Back</Link></div>;

  return (
    <div className="labels-page">
      <div className="labels-toolbar no-print">
        <Link to={`/verify?b=${batch.id}`} className="btn btn-ghost">← Back</Link>
        <div>
          <strong>{batch.productName}</strong> · lot {batch.batchNumber} · {serials ? `${serials.length} serials` : "serials not available on this device"}
        </div>
        <button className="btn btn-primary" onClick={() => window.print()}>Print</button>
      </div>
      <p className="no-print muted small">
        QR codes open <code>{publicOrigin()}</code>.{" "}
        {qrReachableFromPhone()
          ? "Scan them with a phone on the same Wi-Fi as this computer."
          : "This address only works on this computer. Connect to Wi-Fi, or set VITE_PUBLIC_URL, so phones can open it."}
      </p>
      {!serials ? (
        <p className="no-print">The serial list for this batch is held by its manufacturer. Open this page from the manufacturer's device (or import the serial JSON).</p>
      ) : (
        <>
          <div className="labels-grid">
            {serials.slice(0, count).map((s) => (
              <div className="label" key={s}>
                <QRCodeSVG value={verifyUrl(batch.id, s, getProof(batch.id, s))} size={180} level="L" marginSize={2} />
                <div className="label-text">
                  <strong>{batch.productName}</strong>
                  <span>GTIN {batch.gtin}</span>
                  <span>LOT {batch.batchNumber}</span>
                  <span>EXP {fmtDate(batch.expiresAt)}</span>
                  <span className="sn">SN {s}</span>
                </div>
              </div>
            ))}
          </div>
          {count < serials.length && (
            <div className="no-print center"><button className="btn btn-ghost" onClick={() => setCount((c) => c + PAGE * 2)}>Show more ({serials.length - count} remaining)</button></div>
          )}
        </>
      )}
    </div>
  );
}
