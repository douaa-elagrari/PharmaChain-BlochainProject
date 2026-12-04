/**
 * Populates a local chain with a realistic demo supply chain:
 * licensed participants, several batches in different states (in stock,
 * in transit, rejected for cold-chain breach, recalled, dispensed, reported).
 * All organisation names are fictional.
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

async function main() {
  const dep = JSON.parse(fs.readFileSync(path.join(OUT, "deployment.json"), "utf8"));
  const signers = await hre.ethers.getSigners();
  const [admin, regulator, atlas, cedar, medlog, southcare, alamal, centrale, patient] = signers;
  const pc = await hre.ethers.getContractAt("PharmaChain", dep.address);

  const R = {
    REG: await pc.REGULATOR_ROLE(),
    MAN: await pc.MANUFACTURER_ROLE(),
    DIS: await pc.DISTRIBUTOR_ROLE(),
    PHA: await pc.PHARMACY_ROLE(),
  };

  const send = async (label, txPromise) => {
    const tx = await txPromise;
    await tx.wait();
    console.log(`  ✓ ${label}`);
  };

  console.log("Licensing participants…");
  await send("Regulator: National Medicines Authority", pc.connect(admin).licenseParticipant(regulator, R.REG, "National Medicines Authority", "Rabat"));
  await send("Manufacturer: Atlas Pharma Labs", pc.connect(regulator).licenseParticipant(atlas, R.MAN, "Atlas Pharma Labs", "Casablanca"));
  await send("Manufacturer: Cedar Generics", pc.connect(regulator).licenseParticipant(cedar, R.MAN, "Cedar Generics", "Tangier"));
  await send("Distributor: MedLogistics North", pc.connect(regulator).licenseParticipant(medlog, R.DIS, "MedLogistics North", "Kenitra"));
  await send("Distributor: SouthCare Distribution", pc.connect(regulator).licenseParticipant(southcare, R.DIS, "SouthCare Distribution", "Agadir"));
  await send("Pharmacy: Pharmacie Al Amal", pc.connect(regulator).licenseParticipant(alamal, R.PHA, "Pharmacie Al Amal", "Rabat — Agdal"));
  await send("Pharmacy: Pharmacie Centrale", pc.connect(regulator).licenseParticipant(centrale, R.PHA, "Pharmacie Centrale", "Fes — Ville Nouvelle"));

  const now = (await hre.ethers.provider.getBlock("latest")).timestamp;
  const vault = {};

  async function register(maker, spec) {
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
    fs.mkdirSync(COA_DIR, { recursive: true });
    const coaFile = `${spec.batchNumber}.txt`;
    fs.writeFileSync(path.join(COA_DIR, coaFile), coa);
    const docHash = hre.ethers.keccak256(hre.ethers.toUtf8Bytes(coa));
    await send(
      `Batch ${spec.batchNumber} — ${spec.productName} (${spec.quantity} boxes)`,
      pc.connect(maker).registerBatch({
        productName: spec.productName,
        gtin: spec.gtin,
        batchNumber: spec.batchNumber,
        manufacturedAt: now - spec.madeDaysAgo * DAY,
        expiresAt: now + spec.expiresInDays * DAY,
        quantity: spec.quantity,
        serialsRoot: tree.root,
        docHash,
        metadataURI: `/coa/${coaFile}`,
      })
    );
    const id = await pc.computeBatchId(maker.address, spec.gtin, spec.batchNumber);
    vault[id] = { batchNumber: spec.batchNumber, serials, tree: tree.dump() };
    return { id, tree, serials };
  }

  async function ship(from, batchId, to, qty, note) {
    const tx = await pc.connect(from).createShipment(batchId, to, qty, note);
    const rc = await tx.wait();
    const ev = rc.logs.map((l) => pc.interface.parseLog(l)).find((e) => e && e.name === "ShipmentCreated");
    return ev.args.shipmentId;
  }

  const proofOf = (tree, serial) => {
    for (const [i, v] of tree.entries()) if (v[0] === serial) return tree.getProof(i);
  };

  console.log("\nRegistering batches…");
  const para = await register(atlas, {
    productName: "Paracetamol 500 mg — 20 tablets", gtin: "06118000100015", batchNumber: "PCM-26A014",
    prefix: "PCM", maker: "Atlas Pharma Labs", quantity: 240, madeDaysAgo: 30, expiresInDays: 720,
  });
  const amox = await register(atlas, {
    productName: "Amoxicillin 1 g — 12 tablets", gtin: "06118000200012", batchNumber: "AMX-26B007",
    prefix: "AMX", maker: "Atlas Pharma Labs", quantity: 120, madeDaysAgo: 45, expiresInDays: 540,
  });
  const ibu = await register(cedar, {
    productName: "Ibuprofen 400 mg — 30 tablets", gtin: "06119000300019", batchNumber: "IBU-26C221",
    prefix: "IBU", maker: "Cedar Generics", quantity: 180, madeDaysAgo: 12, expiresInDays: 900,
  });
  const ins = await register(cedar, {
    productName: "Insulin glargine 100 U/mL — 5 pens", gtin: "06119000400016", batchNumber: "INS-26D003",
    prefix: "INS", maker: "Cedar Generics", quantity: 60, madeDaysAgo: 8, expiresInDays: 25,
  });

  console.log("\nMoving stock through the supply chain…");
  // Paracetamol: Atlas → MedLogistics → two pharmacies, some boxes dispensed
  let s = await ship(atlas, para.id, medlog, 160, "Truck MA-4471 · 2 pallets · seal #88213");
  await send("MedLogistics accepts paracetamol", pc.connect(medlog).acceptShipment(s, "Seal intact, count verified"));
  s = await ship(medlog, para.id, alamal, 40, "Van 7 · morning route Rabat");
  await send("Al Amal accepts paracetamol", pc.connect(alamal).acceptShipment(s, "Received by pharmacist on duty"));
  s = await ship(medlog, para.id, centrale, 30, "Courier FES-12");
  await send("Centrale accepts paracetamol", pc.connect(centrale).acceptShipment(s, "OK"));
  for (const serial of para.serials.slice(0, 5)) {
    await send(`Al Amal dispenses ${serial}`, pc.connect(alamal).dispense(para.id, serial, proofOf(para.tree, serial)));
  }

  // Amoxicillin: shipped, then recalled — pharmacy returns stock
  s = await ship(atlas, amox.id, southcare, 80, "Truck MA-5520");
  await send("SouthCare accepts amoxicillin", pc.connect(southcare).acceptShipment(s, ""));
  s = await ship(southcare, amox.id, centrale, 20, "Courier FES-03");
  await send("Centrale accepts amoxicillin", pc.connect(centrale).acceptShipment(s, ""));
  await send(
    "Atlas recalls AMX-26B007",
    pc.connect(atlas).recallBatch(amox.id, "Out-of-specification dissolution results in stability testing (QC ref. QC-2611)")
  );
  s = await ship(centrale, amox.id, atlas, 20, "Recall return — quarantine bag #RC-19");
  await send("Atlas receives recall return", pc.connect(atlas).acceptShipment(s, "Quarantined for destruction"));

  // Ibuprofen: pending shipment (shows up in MedLogistics' inbox)
  await ship(cedar, ibu.id, medlog, 100, "Truck TG-1180 · ETA tomorrow 09:00");
  console.log("  ✓ Cedar → MedLogistics ibuprofen shipment left pending");

  // Insulin: cold-chain breach → rejected, then re-shipped and accepted
  s = await ship(cedar, ins.id, southcare, 30, "Refrigerated truck TG-2201");
  await send("SouthCare rejects insulin (cold chain)", pc.connect(southcare).rejectShipment(s, "Data logger shows 14 °C for 3 h — cold-chain breach"));
  s = await ship(cedar, ins.id, southcare, 30, "Refrigerated truck TG-2207 · logger #L-552");
  await send("SouthCare accepts replacement insulin", pc.connect(southcare).acceptShipment(s, "2–8 °C maintained"));

  console.log("\nPublic reports…");
  await send(
    "Patient reports suspicious box",
    pc.connect(patient).reportSuspicious(para.id, "Box bought online — print quality looks different from my usual pack")
  );
  await send(
    "Unknown batch reported",
    pc.connect(patient).reportSuspicious(hre.ethers.id("FAKE-LOT-9999"), "QR on box points to a batch that does not exist")
  );

  fs.writeFileSync(path.join(OUT, "seed-serials.json"), JSON.stringify(vault));
  console.log(`\nWrote serial vault for ${Object.keys(vault).length} batches → frontend/src/contracts/seed-serials.json`);
  console.log("\nDemo accounts (Hardhat defaults — never use on a real network):");
  const names = ["Admin", "Regulator", "Atlas Pharma Labs", "Cedar Generics", "MedLogistics North", "SouthCare Distribution", "Pharmacie Al Amal", "Pharmacie Centrale", "Patient"];
  names.forEach((n, i) => console.log(`  #${i} ${n.padEnd(24)} ${signers[i].address}`));
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
