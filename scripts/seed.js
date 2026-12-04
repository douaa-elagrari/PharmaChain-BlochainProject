/**
 * Populates a chain with a realistic demo supply chain:
 * licensed participants, several batches in different states (in stock,
 * in transit, rejected for cold-chain breach, recalled, dispensed, reported).
 * All organisation names are fictional.
 *
 * Local chain (npm run seed): uses Hardhat's 9 pre-funded accounts.
 * Public testnet (npm run seed:sepolia): the deployer (admin) creates 8 new wallets, saves their keys in
 * .sepolia-wallets.json (git-ignored, importable into MetaMask) and tops each one up with just enough test ETH.
 */
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const hre = require("hardhat");
const { StandardMerkleTree } = require("@openzeppelin/merkle-tree");

const OUT = path.join(__dirname, "..", "frontend", "src", "contracts");
const COA_DIR = path.join(__dirname, "..", "frontend", "public", "coa");
const DAY = 86400;
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // no 0/O/1/I confusion

function randomSerial(prefix) {
  const bytes = crypto.randomBytes(10);
  let s = "";
  for (const b of bytes) s += ALPHABET[b % ALPHABET.length];
  return `${prefix}-${s}`;
}

function makeSerials(prefix, n) {
  const set = new Set();
  while (set.size < n) set.add(randomSerial(prefix));
  return [...set];
}

const NAMES = [
  "Admin", "Regulator", "Atlas Pharma Labs", "Cedar Generics", "MedLogistics North", "SouthCare Distribution",
  "Pharmacie Al Amal", "Pharmacie Centrale", "Patient", "Sahel Pharma Distribution", "Pharmacie Ennour", "Pharmacie El Chifa",
];
const NET = hre.network.name;
const IS_LOCAL = NET === "localhost" || NET === "hardhat";
const WALLETS_FILE = path.join(__dirname, "..", `.${NET}-wallets.json`);
// Public testnet: pay a small, fixed fee instead of the wallet default, so a faucet drip covers the whole story.
const GAS_PER_TX = 2_500_000n; // above the most expensive call (a shipment with a long note uses ~1.6M)
let overrides = {};

/**
 * Public RPC endpoints are load-balanced: right after a block, the next request can reach a node that hasn't seen it
 * yet (balance still 0, shipment not found, stale nonce), and nodes refuse a second pending transaction from a
 * "delegated" (EIP-7702 smart) account. All of these fail before the transaction is broadcast, so retrying is safe.
 */
const STALE_VIEW = /in-flight transaction limit|insufficient funds|gas required exceeds|out of gas|nonce too low|execution reverted|CALL_EXCEPTION|missing revert data/i;
/** Contract errors meaning "this step was already done by an earlier, interrupted run". */
const ALREADY_DONE = new Set(["ShipmentNotPending", "AlreadyRecalled", "SerialAlreadyDispensed", "BatchAlreadyExists"]);
let contractInterface = null;
function revertName(e) {
  if (e?.revert?.name) return e.revert.name;
  const data = e?.data ?? e?.error?.data ?? e?.info?.error?.data;
  try {
    return contractInterface?.parseError(typeof data === "string" ? data : data?.data)?.name ?? null;
  } catch {
    return null;
  }
}
async function retrying(sendFn) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await sendFn();
    } catch (e) {
      if (ALREADY_DONE.has(revertName(e))) throw e; // a real answer, not a lagging node
      const msg = `${e?.code ?? ""} ${e?.shortMessage ?? ""} ${e?.message ?? e}`;
      if (IS_LOCAL || !STALE_VIEW.test(msg) || attempt >= 15) throw e;
      if (attempt === 1) process.stdout.write("    (node not synced yet, retrying)\n");
      await new Promise((r) => setTimeout(r, 4000));
    }
  }
}

/** Local: Hardhat's accounts. Testnet: deployer + 8 saved (or newly created) wallets. */
async function participants() {
  const signers = await hre.ethers.getSigners();
  if (IS_LOCAL) return signers.slice(0, NAMES.length);
  const saved = fs.existsSync(WALLETS_FILE) ? JSON.parse(fs.readFileSync(WALLETS_FILE, "utf8")) : [];
  if (saved.length < NAMES.length - 1) {
    const added = NAMES.slice(1 + saved.length).map((name) => {
      const w = hre.ethers.Wallet.createRandom();
      return { name, address: w.address, privateKey: w.privateKey };
    });
    saved.push(...added);
    fs.writeFileSync(WALLETS_FILE, JSON.stringify(saved, null, 2) + "\n", { mode: 0o600 });
    console.log(`Created ${added.length} wallets → ${path.basename(WALLETS_FILE)} (keep it private; git ignores it)`);
  }
  return [signers[0], ...saved.map((s) => new hre.ethers.Wallet(s.privateKey, hre.ethers.provider))];
}

async function main() {
  const depFile = path.join(OUT, IS_LOCAL ? "deployment.json" : `deployment.${NET}.json`);
  const dep = JSON.parse(fs.readFileSync(depFile, "utf8"));
  const signers = await participants();
  const [admin, regulator, atlas, cedar, medlog, southcare, alamal, centrale, patient, sahel, ennour, chifa] = signers;
  const pc = await hre.ethers.getContractAt("PharmaChain", dep.address);
  contractInterface = pc.interface;
  const provider = hre.ethers.provider;

  let perTx = 0n;
  if (!IS_LOCAL) {
    const fee = await provider.getFeeData();
    const base = (await provider.getBlock("latest")).baseFeePerGas ?? fee.gasPrice;
    const tip = hre.ethers.parseUnits(process.env.SEED_TIP_GWEI || "0.01", "gwei");
    const maxFeePerGas = base * 2n + tip;
    overrides = { maxFeePerGas, maxPriorityFeePerGas: tip };
    perTx = GAS_PER_TX * maxFeePerGas;
    const need = perTx * 8n; // enough for several wallet top-ups
    const have = await provider.getBalance(admin.address);
    console.log(`Network ${NET} · contract ${dep.address}`);
    console.log(`Admin ${admin.address} holds ${hre.ethers.formatEther(have)} ETH; this run needs at most ~${hre.ethers.formatEther(need)} ETH`);
    if (have < need) throw new Error("Not enough test ETH in the admin wallet: get more from a Sepolia faucet, or retry when fees are lower.");
  }

  /** Testnet only: make sure a wallet can pay for its next transaction. */
  const fund = async (who) => {
    if (IS_LOCAL || who.address === admin.address) return;
    const balance = await provider.getBalance(who.address);
    if (balance >= perTx) return;
    // Top up to twice the worst-case cost of one transaction; most wallets never need a second top-up.
    const tx = await retrying(() => admin.sendTransaction({ to: who.address, value: perTx * 2n - balance, ...overrides }));
    await tx.wait();
  };

  const R = {
    REG: await pc.REGULATOR_ROLE(),
    MAN: await pc.MANUFACTURER_ROLE(),
    DIS: await pc.DISTRIBUTOR_ROLE(),
    PHA: await pc.PHARMACY_ROLE(),
  };

  /** Sign as `from`, wait for the block, print a line. */
  const send = async (label, from, call) => {
    await fund(from);
    let tx;
    try {
      tx = await retrying(() => call(pc.connect(from), overrides));
    } catch (e) {
      if (!IS_LOCAL && ALREADY_DONE.has(revertName(e))) return console.log(`  · ${label} (already done)`);
      throw e;
    }
    await tx.wait();
    console.log(`  ✓ ${label}`);
  };
  /** Public reports can't be detected by a revert, so look for an identical one first. */
  const report = async (label, batchId, note) => {
    if (!IS_LOCAL) {
      const existing = await pc.getReports();
      if (existing.some((r) => r.batchId === batchId && r.reporter === patient.address && r.note === note)) return console.log(`  · ${label} (already done)`);
    }
    await send(label, patient, (c, o) => c.reportSuspicious(batchId, note, o));
  };

  console.log("Licensing participants…");
  const license = async (label, by, who, role, name, place) => {
    const p = await pc.getParticipant(who.address);
    if (p.active && p.role === role && p.name === name && p.location === place) return console.log(`  · ${label} (already licensed)`);
    await send(label, by, (c, o) => c.licenseParticipant(who, role, name, place, o));
  };
  await license("Regulator: National Medicines Authority", admin, regulator, R.REG, "National Medicines Authority", "Algiers");
  await license("Manufacturer: Atlas Pharma Labs", regulator, atlas, R.MAN, "Atlas Pharma Labs", "Algiers — Rouiba");
  await license("Manufacturer: Cedar Generics", regulator, cedar, R.MAN, "Cedar Generics", "Oran");
  await license("Distributor: MedLogistics North", regulator, medlog, R.DIS, "MedLogistics North", "Blida");
  await license("Distributor: SouthCare Distribution", regulator, southcare, R.DIS, "SouthCare Distribution", "Ghardaïa");
  await license("Pharmacy: Pharmacie Al Amal", regulator, alamal, R.PHA, "Pharmacie Al Amal", "Algiers — Hydra");
  await license("Pharmacy: Pharmacie Centrale", regulator, centrale, R.PHA, "Pharmacie Centrale", "Constantine — Centre-ville");
  await license("Distributor: Sahel Pharma Distribution", regulator, sahel, R.DIS, "Sahel Pharma Distribution", "Sétif");
  await license("Pharmacy: Pharmacie Ennour", regulator, ennour, R.PHA, "Pharmacie Ennour", "Tlemcen");
  await license("Pharmacy: Pharmacie El Chifa", regulator, chifa, R.PHA, "Pharmacie El Chifa", "Annaba");

  // Resumable on a public network: every step checks the chain first and skips what an earlier run already did.

  const now = (await hre.ethers.provider.getBlock("latest")).timestamp;
  const vaultFile = IS_LOCAL ? "seed-serials.json" : `seed-serials.${NET}.json`;
  const vaultPath = path.join(OUT, vaultFile);
  // On a public network, keep the serials of parts seeded by earlier runs.
  const vault = !IS_LOCAL && fs.existsSync(vaultPath) ? JSON.parse(fs.readFileSync(vaultPath, "utf8")) : {};
  const saveVault = () => fs.writeFileSync(vaultPath, JSON.stringify(vault));

  async function register(maker, spec) {
    const id = await pc.computeBatchId(maker.address, spec.gtin, spec.batchNumber);
    if (!IS_LOCAL && (await pc.batchExists(id))) {
      // Resuming an interrupted run: reuse the saved serials if this batch's list was saved.
      const v = vault[id];
      console.log(`  · Batch ${spec.batchNumber} already registered${v ? "" : " (serial list lost in an interrupted run: no labels or dispensing for it)"}`);
      return { id, tree: v ? StandardMerkleTree.load(v.tree) : null, serials: v ? v.serials : null };
    }
    const serials = makeSerials(spec.prefix, spec.quantity);
    const tree = StandardMerkleTree.of(serials.map((s) => [s]), ["string"]);
    // Certificate of Analysis: the file is published off-chain, only its hash goes on-chain.
    const coa = [
      "CERTIFICATE OF ANALYSIS (demo document)",
      "========================================",
      `Product        : ${spec.productName}`,
      `GTIN           : ${spec.gtin}`,
      `Batch / lot    : ${spec.batchNumber}`,
      `Quantity       : ${spec.quantity} boxes`,
      `Manufacturer   : ${spec.maker}`,
      `Manufactured   : ${new Date((now - spec.madeDaysAgo * DAY) * 1000).toISOString().slice(0, 10)}`,
      `Expiry         : ${new Date((now + spec.expiresInDays * DAY) * 1000).toISOString().slice(0, 10)}`,
      "",
      "Test                     Specification        Result",
      "Assay                    95.0 – 105.0 %       99.4 %",
      "Dissolution (30 min)     ≥ 80 %               91 %",
      "Uniformity of dosage     AV ≤ 15              4.2",
      "Microbial limits         TAMC ≤ 10³ cfu/g     < 10 cfu/g",
      "",
      "Released by the Qualified Person.",
      "",
    ].join("\n");
    const coaDir = IS_LOCAL ? COA_DIR : path.join(COA_DIR, NET); // testnet CoAs have their own dates
    fs.mkdirSync(coaDir, { recursive: true });
    const coaFile = `${IS_LOCAL ? "" : NET + "/"}${spec.batchNumber}.txt`;
    fs.writeFileSync(path.join(COA_DIR, coaFile), coa);
    const docHash = hre.ethers.keccak256(hre.ethers.toUtf8Bytes(coa));
    await send(`Batch ${spec.batchNumber} — ${spec.productName} (${spec.quantity} boxes)`, maker, (c, o) => c.registerBatch({
        productName: spec.productName,
        gtin: spec.gtin,
        batchNumber: spec.batchNumber,
        manufacturedAt: now - spec.madeDaysAgo * DAY,
        expiresAt: now + spec.expiresInDays * DAY,
        quantity: spec.quantity,
        serialsRoot: tree.root,
        docHash,
        metadataURI: `/coa/${coaFile}`,
      }, o));
    vault[id] = { batchNumber: spec.batchNumber, serials, tree: tree.dump() };
    saveVault(); // straight away, so an interrupted run never loses a batch's serials
    return { id, tree, serials };
  }

  async function ship(from, batchId, to, qty, note) {
    if (!IS_LOCAL) {
      // Already created by an interrupted run? Reuse it instead of shipping twice.
      const same = (await pc.getShipmentsForBatch(batchId)).find(
        (x) => x.from === from.address && x.to === to.address && Number(x.quantity) === qty && x.note === note
      );
      if (same) return same.id;
    }
    await fund(from);
    const tx = await retrying(() => pc.connect(from).createShipment(batchId, to, qty, note, overrides));
    const rc = await tx.wait();
    const ev = rc.logs.map((l) => pc.interface.parseLog(l)).find((e) => e && e.name === "ShipmentCreated");
    return ev.args.shipmentId;
  }

  const proofOf = (tree, serial) => {
    for (const [i, v] of tree.entries()) if (v[0] === serial) return tree.getProof(i);
  };

  {
  console.log("\nRegistering batches…");
  const para = await register(atlas, {
    productName: "Paracetamol 500 mg — 20 tablets", gtin: "06130001000014", batchNumber: "PCM-26A014",
    prefix: "PCM", maker: "Atlas Pharma Labs", quantity: 240, madeDaysAgo: 30, expiresInDays: 720,
  });
  const amox = await register(atlas, {
    productName: "Amoxicillin 1 g — 12 tablets", gtin: "06130002000013", batchNumber: "AMX-26B007",
    prefix: "AMX", maker: "Atlas Pharma Labs", quantity: 120, madeDaysAgo: 45, expiresInDays: 540,
  });
  const ibu = await register(cedar, {
    productName: "Ibuprofen 400 mg — 30 tablets", gtin: "06130003000012", batchNumber: "IBU-26C221",
    prefix: "IBU", maker: "Cedar Generics", quantity: 180, madeDaysAgo: 12, expiresInDays: 900,
  });
  const ins = await register(cedar, {
    productName: "Insulin glargine 100 U/mL — 5 pens", gtin: "06130004000011", batchNumber: "INS-26D003",
    prefix: "INS", maker: "Cedar Generics", quantity: 60, madeDaysAgo: 8, expiresInDays: 25,
  });

  {
  console.log("\nMoving stock through the supply chain…");
  // Paracetamol: Atlas → MedLogistics → two pharmacies, some boxes dispensed
  let s = await ship(atlas, para.id, medlog, 160, "Truck 16-4471 · 2 pallets · seal #88213");
  await send("MedLogistics accepts paracetamol", medlog, (c, o) => c.acceptShipment(s, "Seal intact, count verified", o));
  s = await ship(medlog, para.id, alamal, 40, "Van 7 · morning route Algiers");
  await send("Al Amal accepts paracetamol", alamal, (c, o) => c.acceptShipment(s, "Received by pharmacist on duty", o));
  s = await ship(medlog, para.id, centrale, 30, "Courier CST-12");
  await send("Centrale accepts paracetamol", centrale, (c, o) => c.acceptShipment(s, "OK", o));
  for (const serial of (para.serials ?? []).slice(0, 5)) {
    await send(`Al Amal dispenses ${serial}`, alamal, (c, o) => c.dispense(para.id, serial, proofOf(para.tree, serial), o));
  }

  // Amoxicillin: shipped, then recalled — pharmacy returns stock
  s = await ship(atlas, amox.id, southcare, 80, "Truck 16-5520");
  await send("SouthCare accepts amoxicillin", southcare, (c, o) => c.acceptShipment(s, "", o));
  s = await ship(southcare, amox.id, centrale, 20, "Courier CST-03");
  await send("Centrale accepts amoxicillin", centrale, (c, o) => c.acceptShipment(s, "", o));
  await send("Atlas recalls AMX-26B007", atlas, (c, o) => c.recallBatch(amox.id, "Out-of-specification dissolution results in stability testing (QC ref. QC-2611)", o));
  s = await ship(centrale, amox.id, atlas, 20, "Recall return — quarantine bag #RC-19");
  await send("Atlas receives recall return", atlas, (c, o) => c.acceptShipment(s, "Quarantined for destruction", o));

  // Ibuprofen: pending shipment (shows up in MedLogistics' inbox)
  await ship(cedar, ibu.id, medlog, 100, "Truck 31-1180 · ETA tomorrow 09:00");
  console.log("  ✓ Cedar → MedLogistics ibuprofen shipment left pending");

  // Insulin: cold-chain breach → rejected, then re-shipped and accepted
  s = await ship(cedar, ins.id, southcare, 30, "Refrigerated truck 31-2201");
  await send("SouthCare rejects insulin (cold chain)", southcare, (c, o) => c.rejectShipment(s, "Data logger shows 14 °C for 3 h — cold-chain breach", o));
  s = await ship(cedar, ins.id, southcare, 30, "Refrigerated truck 31-2207 · logger #L-552");
  await send("SouthCare accepts replacement insulin", southcare, (c, o) => c.acceptShipment(s, "2–8 °C maintained", o));

  console.log("\nPublic reports…");
  await report("Patient reports suspicious box", para.id, "Box bought online — print quality looks different from my usual pack");
  await report("Unknown batch reported", hre.ethers.id("FAKE-LOT-9999"), "QR on box points to a batch that does not exist");
  saveVault();
  }
  }

  {
    console.log("\nExtended story: more batches across the country…");
    const omp = await register(atlas, {
      productName: "Omeprazole 20 mg — 28 capsules", gtin: "06130006000019", batchNumber: "OMP-26F118",
      prefix: "OMP", maker: "Atlas Pharma Labs", quantity: 200, madeDaysAgo: 20, expiresInDays: 760,
    });
    saveVault();
    const met = await register(cedar, {
      productName: "Metformin 850 mg — 30 tablets", gtin: "06130007000018", batchNumber: "MET-26G045",
      prefix: "MET", maker: "Cedar Generics", quantity: 150, madeDaysAgo: 15, expiresInDays: 700,
    });
    saveVault();
    const sal = await register(cedar, {
      productName: "Salbutamol 100 µg inhaler — 200 doses", gtin: "06130008000017", batchNumber: "SAL-26H310",
      prefix: "SAL", maker: "Cedar Generics", quantity: 80, madeDaysAgo: 40, expiresInDays: 600,
    });
    saveVault();

    // Omeprazole: Atlas → Sahel (Sétif) → pharmacies in Tlemcen and Annaba; one shipment cancelled by mistake
    {
    let t = await ship(atlas, omp.id, sahel, 120, "Truck 16-6103 · 3 pallets · seal #90412");
    await send("Sahel accepts omeprazole", sahel, (c, o) => c.acceptShipment(t, "Seal intact, 120 boxes counted", o));
    t = await ship(sahel, omp.id, ennour, 10, "Courier TLM-07");
    await send("Sahel cancels a mis-addressed shipment", sahel, (c, o) => c.cancelShipment(t, o));
    t = await ship(sahel, omp.id, ennour, 40, "Courier TLM-08 · corrected address");
    await send("Ennour accepts omeprazole", ennour, (c, o) => c.acceptShipment(t, "Received, stored at room temperature", o));
    t = await ship(sahel, omp.id, chifa, 30, "Van 19-221 · coastal route");
    await send("El Chifa accepts omeprazole", chifa, (c, o) => c.acceptShipment(t, "OK", o));
    for (const serial of (omp.serials ?? []).slice(0, 4)) await send(`Ennour dispenses ${serial}`, ennour, (c, o) => c.dispense(omp.id, serial, proofOf(omp.tree, serial), o));
    for (const serial of (omp.serials ?? []).slice(4, 7)) await send(`El Chifa dispenses ${serial}`, chifa, (c, o) => c.dispense(omp.id, serial, proofOf(omp.tree, serial), o));

    // Metformin: Cedar → MedLogistics → pharmacy, and distributor-to-distributor transfer to Sahel
    t = await ship(cedar, met.id, medlog, 100, "Truck 31-1422");
    await send("MedLogistics accepts metformin", medlog, (c, o) => c.acceptShipment(t, "Count verified", o));
    t = await ship(medlog, met.id, alamal, 25, "Van 7 · afternoon route Algiers");
    await send("Al Amal accepts metformin", alamal, (c, o) => c.acceptShipment(t, "", o));
    t = await ship(medlog, met.id, sahel, 30, "Truck 09-3310 · inter-depot transfer");
    await send("Sahel accepts metformin from MedLogistics", sahel, (c, o) => c.acceptShipment(t, "Restock for the eastern region", o));
    for (const serial of (met.serials ?? []).slice(0, 3)) await send(`Al Amal dispenses ${serial}`, alamal, (c, o) => c.dispense(met.id, serial, proofOf(met.tree, serial), o));

    // Salbutamol: distributed, then recalled by Cedar; stock flows back to the manufacturer
    t = await ship(cedar, sal.id, southcare, 50, "Truck 31-1477");
    await send("SouthCare accepts salbutamol", southcare, (c, o) => c.acceptShipment(t, "", o));
    t = await ship(southcare, sal.id, centrale, 20, "Courier CST-21");
    await send("Centrale accepts salbutamol", centrale, (c, o) => c.acceptShipment(t, "", o));
    await send("Cedar recalls SAL-26H310", cedar, (c, o) => c.recallBatch(sal.id, "Valve defect: some inhalers may deliver an incorrect dose (CAPA-0912)", o));
    t = await ship(centrale, sal.id, cedar, 20, "Recall return — sealed bin #RC-31");
    await send("Cedar receives Centrale's return", cedar, (c, o) => c.acceptShipment(t, "Quarantined", o));
    t = await ship(southcare, sal.id, cedar, 30, "Recall return — pallet #RC-32");
    await send("Cedar receives SouthCare's return", cedar, (c, o) => c.acceptShipment(t, "Quarantined", o));

    await report("Patient reports a metformin box", met.id, "Blister colour differs from the previous box");
    }
  }

  saveVault();
  console.log(`\nSerial vault holds ${Object.keys(vault).length} batches → frontend/src/contracts/${vaultFile}`);
  console.log(IS_LOCAL ? "\nDemo accounts (Hardhat defaults — never use on a real network):" : `\nAccounts (private keys in ${path.basename(WALLETS_FILE)}, importable into MetaMask):`);
  NAMES.forEach((n, i) => console.log(`  #${i} ${n.padEnd(24)} ${signers[i].address}`));
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
