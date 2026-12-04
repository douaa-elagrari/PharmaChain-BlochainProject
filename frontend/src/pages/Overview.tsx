import { Link, useNavigate } from "react-router-dom";
import { DEPLOYMENT, fetchAllBatches, iface, readProvider, reader, timeAgo, short } from "../lib/chain";
import { useBlock, useChainQuery, useParticipants } from "../lib/state";
import { BatchBadge, Card, Empty, Icon, Party, RoleBadge, Stat } from "../components/ui";

type FeedItem = { name: string; args: any; block: number; ts: number; tx: string; index: number };
const blockTimes = new Map<number, number>();

async function fetchFeed(): Promise<FeedItem[]> {
  const latest = await readProvider.getBlockNumber();
  const logs = await readProvider.getLogs({ address: DEPLOYMENT.address, fromBlock: Math.max(DEPLOYMENT.deployBlock, latest - 5000), toBlock: latest });
  const items: FeedItem[] = [];
  for (const l of logs.slice(-40)) {
    const parsed = iface.parseLog(l);
    if (!parsed || parsed.name.startsWith("Role")) continue;
    if (!blockTimes.has(l.blockNumber)) blockTimes.set(l.blockNumber, (await readProvider.getBlock(l.blockNumber))!.timestamp);
    items.push({ name: parsed.name, args: parsed.args, block: l.blockNumber, ts: blockTimes.get(l.blockNumber)!, tx: l.transactionHash, index: l.index });
  }
  return items.reverse();
}

const FEED: Record<string, { icon: string; tone: string; render: (a: any) => JSX.Element }> = {
  ParticipantLicensed: { icon: "users", tone: "teal", render: (a) => <><Party address={a.account} /> licensed</> },
  ParticipantSuspended: { icon: "x", tone: "red", render: (a) => <><Party address={a.account} /> licence suspended</> },
  BatchRegistered: { icon: "factory", tone: "teal", render: (a) => <><Party address={a.manufacturer} /> registered <strong>{a.productName}</strong> · lot {a.batchNumber} ({Number(a.quantity)} boxes)</> },
  ShipmentCreated: { icon: "truck", tone: "blue", render: (a) => <><Party address={a.from} /> shipped {Number(a.quantity)} boxes to <Party address={a.to} /></> },
  ShipmentAccepted: { icon: "check", tone: "green", render: (a) => <><Party address={a.to} /> confirmed receipt of shipment #{Number(a.shipmentId)}</> },
  ShipmentRejected: { icon: "x", tone: "red", render: (a) => <><Party address={a.to} /> rejected shipment #{Number(a.shipmentId)} — <em>{a.reason}</em></> },
  ShipmentCancelled: { icon: "x", tone: "gray", render: (a) => <><Party address={a.from} /> cancelled shipment #{Number(a.shipmentId)}</> },
  BatchRecalled: { icon: "recall", tone: "red", render: (a) => <><strong>Recall</strong> by <Party address={a.by} /> — <em>{a.reason}</em></> },
  SerialDispensed: { icon: "pill", tone: "purple", render: (a) => <><Party address={a.pharmacy} /> dispensed a box (serial {short(a.serialHash, 4)})</> },
  CounterfeitReported: { icon: "flag", tone: "amber", render: (a) => <>Public report: <em>{a.note}</em></> },
};

export default function Overview() {
  const nav = useNavigate();
  const { now } = useBlock();
  const participants = useParticipants();
  const { data: stats } = useChainQuery(async () => {
    const [batches, shipments, recalls, reports, people] = await reader.stats();
    return { batches: Number(batches), shipments: Number(shipments), recalls: Number(recalls), reports: Number(reports), people: Number(people) };
  });
  const { data: batches } = useChainQuery(fetchAllBatches);
  const { data: feed } = useChainQuery(fetchFeed);
  const boxes = batches?.reduce((s, b) => s + b.quantity, 0) ?? 0;
  const dispensed = batches?.reduce((s, b) => s + b.dispensedCount, 0) ?? 0;

  return (
    <div className="page">
      <section className="hero">
        <div className="hero-text">
          <span className="eyebrow"><Icon name="cube" size={14} /> Decentralised medicine registry</span>
          <h1>Every box traceable.<br />Every counterfeit exposed.</h1>
          <p>
            Manufacturers register batches on a shared ledger, custody moves only when both sides sign, recalls reach everyone instantly,
            and anyone can verify a box in seconds — no account needed. No single operator can insert a fake batch or erase a real one.
          </p>
          <div className="hero-actions">
            <button className="btn btn-primary btn-lg" onClick={() => nav("/verify")}><Icon name="scan" /> Verify a medicine</button>
            <button className="btn btn-ghost btn-lg" onClick={() => nav("/batches")}>Explore batches</button>
          </div>
        </div>
        <div className="hero-flow">
          {[
            { icon: "factory", t: "Manufacturer", d: "registers batch + serial Merkle root" },
            { icon: "truck", t: "Distributor", d: "accepts custody, forwards stock" },
            { icon: "inbox", t: "Pharmacy", d: "verifies at reception, dispenses per box" },
            { icon: "shield", t: "Patient", d: "scans the QR — authentic, recalled or cloned?" },
          ].map((s, i) => (
            <div className="flow-step" key={i} style={{ animationDelay: `${i * 120}ms` }}>
              <span className="flow-icon"><Icon name={s.icon} size={20} /></span>
              <div><strong>{s.t}</strong><small>{s.d}</small></div>
            </div>
          ))}
        </div>
      </section>

      <div className="stats">
        <Stat label="Batches registered" value={stats?.batches ?? "…"} icon="box" hint={`${boxes.toLocaleString()} boxes`} />
        <Stat label="Custody transfers" value={stats?.shipments ?? "…"} icon="truck" tone="blue" />
        <Stat label="Boxes dispensed" value={dispensed} icon="pill" tone="purple" hint="each serial once only" />
        <Stat label="Batches recalled" value={stats?.recalls ?? "…"} icon="recall" tone="red" />
        <Stat label="Public reports" value={stats?.reports ?? "…"} icon="flag" tone="amber" />
        <Stat label="Licensed participants" value={stats?.people ?? "…"} icon="users" tone="gray" />
      </div>

      <div className="grid-2">
        <Card title="Live ledger activity" icon="cube" actions={<span className="live"><span className="live-dot" /> live</span>}>
          {!feed?.length ? <Empty>No activity yet.</Empty> : (
            <ul className="feed">
              {feed.map((f) => {
                const m = FEED[f.name];
                if (!m) return null;
                return (
                  <li key={`${f.tx}-${f.index}`} className={`feed-item tone-${m.tone}`}>
                    <span className="feed-icon"><Icon name={m.icon} size={15} /></span>
                    <div className="feed-text">{m.render(f.args)}</div>
                    <div className="feed-meta"><span>#{f.block}</span><span>{timeAgo(f.ts, now || undefined)}</span></div>
                  </li>
                );
              })}
            </ul>
          )}
        </Card>

        <div className="stack">
          <Card title="Recent batches" icon="box" actions={<Link to="/batches" className="link">View all →</Link>}>
            {!batches?.length ? <Empty>No batches yet.</Empty> : (
              <ul className="mini-list">
                {batches.slice(0, 5).map((b) => (
                  <li key={b.id} onClick={() => nav(`/verify?b=${b.id}`)}>
                    <div><strong>{b.productName}</strong><small>Lot {b.batchNumber} · <Party address={b.manufacturer} /></small></div>
                    <BatchBadge batch={b} />
                  </li>
                ))}
              </ul>
            )}
          </Card>
          <Card title="Network participants" icon="users">
            <ul className="mini-list">
              {[...participants.values()].map((p) => (
                <li key={p.address}>
                  <div><strong>{p.name}</strong><small>{p.location} · <code>{short(p.address)}</code></small></div>
                  {p.active ? <RoleBadge role={p.role} /> : <span className="badge badge-recalled">suspended</span>}
                </li>
              ))}
            </ul>
          </Card>
        </div>
      </div>

      <Card title="Why a blockchain and not a central database?" icon="shield" className="why">
        <div className="why-grid">
          <div><h4>No single point of failure</h4><p>Every node holds the full registry. Compromising one server — or bribing one operator — cannot insert a counterfeit batch or erase a genuine one.</p></div>
          <div><h4>Tamper-evident history</h4><p>Each custody event is part of a hash-linked chain of blocks. Rewriting history would break every block after it, which any participant would detect.</p></div>
          <div><h4>Two-party custody</h4><p>Stock changes hands only when the sender ships <em>and</em> the receiver confirms. Nobody can claim a delivery the other side didn't sign for.</p></div>
          <div><h4>Clone detection</h4><p>Serials are committed via a Merkle root; each one can be dispensed exactly once. A copied QR code is flagged the moment it's scanned a second time.</p></div>
        </div>
      </Card>
    </div>
  );
}
