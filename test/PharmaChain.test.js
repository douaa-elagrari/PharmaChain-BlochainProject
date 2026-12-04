const { expect } = require("chai");
const { ethers } = require("hardhat");
const { loadFixture, time } = require("@nomicfoundation/hardhat-toolbox/network-helpers");
const { anyValue } = require("@nomicfoundation/hardhat-chai-matchers/withArgs");
const { StandardMerkleTree } = require("@openzeppelin/merkle-tree");

const DAY = 24 * 60 * 60;
const Status = { None: 0, Active: 1, Recalled: 2 };
const Ship = { None: 0, Pending: 1, Accepted: 2, Rejected: 3, Cancelled: 4 };
const Kind = { Registered: 0, Shipped: 1, Received: 2, Rejected: 3, Cancelled: 4, Dispensed: 5, Recalled: 6, Reported: 7 };

function makeSerials(prefix, n) {
  return Array.from({ length: n }, (_, i) => `${prefix}-${String(i + 1).padStart(6, "0")}`);
}
function makeTree(serials) {
  return StandardMerkleTree.of(serials.map((s) => [s]), ["string"]);
}
function proofFor(tree, serial) {
  for (const [i, v] of tree.entries()) if (v[0] === serial) return tree.getProof(i);
  throw new Error("serial not in tree");
}

async function deployFixture() {
  const [admin, regulator, maker, maker2, distributor, distributor2, pharmacy, pharmacy2, patient] =
    await ethers.getSigners();
  const pc = await ethers.deployContract("PharmaChain", [admin.address]);

  const R = {
    REG: await pc.REGULATOR_ROLE(),
    MAN: await pc.MANUFACTURER_ROLE(),
    DIS: await pc.DISTRIBUTOR_ROLE(),
    PHA: await pc.PHARMACY_ROLE(),
  };

  await pc.connect(admin).licenseParticipant(regulator, R.REG, "National Medicines Agency", "Algiers");
  await pc.connect(regulator).licenseParticipant(maker, R.MAN, "Atlas Pharma Labs", "Algiers — Rouiba");
  await pc.connect(regulator).licenseParticipant(maker2, R.MAN, "Cedar Generics", "Oran");
  await pc.connect(regulator).licenseParticipant(distributor, R.DIS, "MedLogistics", "Blida");
  await pc.connect(regulator).licenseParticipant(distributor2, R.DIS, "SouthCare Distribution", "Ghardaïa");
  await pc.connect(regulator).licenseParticipant(pharmacy, R.PHA, "Pharmacie Al Amal", "Algiers");
  await pc.connect(regulator).licenseParticipant(pharmacy2, R.PHA, "Pharmacie Centrale", "Constantine");

  const serials = makeSerials("PCM500-L001", 100);
  const tree = makeTree(serials);
  const now = await time.latest();
  const input = {
    productName: "Paracetamol 500 mg tablets",
    gtin: "06131234567893",
    batchNumber: "L001",
    manufacturedAt: now - 10 * DAY,
    expiresAt: now + 365 * DAY,
    quantity: serials.length,
    serialsRoot: tree.root,
    docHash: ethers.keccak256(ethers.toUtf8Bytes("certificate-of-analysis.pdf")),
    metadataURI: "",
  };
  await pc.connect(maker).registerBatch(input);
  const batchId = await pc.computeBatchId(maker.address, input.gtin, input.batchNumber);

  return { pc, R, admin, regulator, maker, maker2, distributor, distributor2, pharmacy, pharmacy2, patient, serials, tree, input, batchId };
}

// Moves `qty` boxes maker → distributor → pharmacy.
async function stockPharmacy(f, qty = 10) {
  const { pc, maker, distributor, pharmacy, batchId } = f;
  await pc.connect(maker).createShipment(batchId, distributor, qty, "truck 1");
  await pc.connect(distributor).acceptShipment(1, "");
  await pc.connect(distributor).createShipment(batchId, pharmacy, qty, "van 7");
  await pc.connect(pharmacy).acceptShipment(2, "");
}

describe("PharmaChain", () => {
  describe("participants & roles", () => {
    it("lets the admin appoint regulators and regulators license operators", async () => {
      const { pc, R, maker, regulator } = await loadFixture(deployFixture);
      expect(await pc.hasRole(R.REG, regulator)).to.equal(true);
      expect(await pc.hasRole(R.MAN, maker)).to.equal(true);
      const p = await pc.getParticipant(maker);
      expect(p.name).to.equal("Atlas Pharma Labs");
      expect(p.active).to.equal(true);
      const [, , , , participants] = await pc.stats();
      expect(participants).to.equal(7n);
    });

    it("blocks non-regulators from licensing", async () => {
      const { pc, R, maker, patient } = await loadFixture(deployFixture);
      await expect(pc.connect(maker).licenseParticipant(patient, R.PHA, "Fake", "x"))
        .to.be.revertedWithCustomError(pc, "AccessControlUnauthorizedAccount");
    });

    it("only the admin may appoint a regulator", async () => {
      const { pc, R, regulator, patient } = await loadFixture(deployFixture);
      await expect(pc.connect(regulator).licenseParticipant(patient, R.REG, "Rogue", "x"))
        .to.be.revertedWithCustomError(pc, "AccessControlUnauthorizedAccount");
    });

    it("rejects unknown roles and empty names", async () => {
      const { pc, R, admin, patient } = await loadFixture(deployFixture);
      await expect(pc.connect(admin).licenseParticipant(patient, ethers.ZeroHash, "X", "")).to.be.reverted;
      await expect(pc.connect(admin).licenseParticipant(patient, R.REG, "", "")).to.be.revertedWithCustomError(pc, "EmptyField");
    });

    it("suspension revokes the role but keeps the profile", async () => {
      const { pc, R, regulator, maker } = await loadFixture(deployFixture);
      await expect(pc.connect(regulator).suspendParticipant(maker)).to.emit(pc, "ParticipantSuspended");
      expect(await pc.hasRole(R.MAN, maker)).to.equal(false);
      expect((await pc.getParticipant(maker)).name).to.equal("Atlas Pharma Labs");
    });

    it("re-licensing with a new role swaps roles (one role per account)", async () => {
      const { pc, R, regulator, distributor } = await loadFixture(deployFixture);
      await pc.connect(regulator).licenseParticipant(distributor, R.PHA, "MedLogistics Retail", "Blida");
      expect(await pc.hasRole(R.DIS, distributor)).to.equal(false);
      expect(await pc.hasRole(R.PHA, distributor)).to.equal(true);
    });

    it("the admin can never hold a licence (separation of powers)", async () => {
      const { pc, R, admin, regulator } = await loadFixture(deployFixture);
      // a regulator cannot license the admin as a pharmacy…
      await expect(pc.connect(regulator).licenseParticipant(admin, R.PHA, "Admin Pharmacy", "Chlef"))
        .to.be.revertedWithCustomError(pc, "AdminCannotHoldLicence");
      // …and the admin cannot appoint itself regulator
      await expect(pc.connect(admin).licenseParticipant(admin, R.REG, "Self-appointed", "Algiers"))
        .to.be.revertedWithCustomError(pc, "AdminCannotHoldLicence");
      expect((await pc.getParticipant(admin)).active).to.equal(false);
    });

    it("a licensed participant can never be made admin", async () => {
      const { pc, admin, pharmacy, patient } = await loadFixture(deployFixture);
      const ADMIN = await pc.DEFAULT_ADMIN_ROLE();
      await expect(pc.connect(admin).grantRole(ADMIN, pharmacy))
        .to.be.revertedWithCustomError(pc, "AdminCannotHoldLicence");
      // an unlicensed address can still become a co-admin
      await pc.connect(admin).grantRole(ADMIN, patient);
      expect(await pc.hasRole(ADMIN, patient)).to.equal(true);
    });
  });

  describe("batch registration", () => {
    it("stores the batch and credits the manufacturer", async () => {
      const { pc, maker, batchId, input, tree } = await loadFixture(deployFixture);
      const b = await pc.getBatch(batchId);
      expect(b.productName).to.equal(input.productName);
      expect(b.manufacturer).to.equal(maker.address);
      expect(b.serialsRoot).to.equal(tree.root);
      expect(b.status).to.equal(Status.Active);
      expect(await pc.holdings(batchId, maker)).to.equal(100n);
      const h = await pc.getHistory(batchId);
      expect(h[0].kind).to.equal(Kind.Registered);
    });

    it("emits BatchRegistered", async () => {
      const { pc, maker, input } = await loadFixture(deployFixture);
      const next = { ...input, batchNumber: "L002" };
      await expect(pc.connect(maker).registerBatch(next))
        .to.emit(pc, "BatchRegistered")
        .withArgs(anyValue, maker.address, next.productName, "L002", next.quantity);
    });

    it("rejects duplicates from the same manufacturer", async () => {
      const { pc, maker, input } = await loadFixture(deployFixture);
      await expect(pc.connect(maker).registerBatch(input)).to.be.revertedWithCustomError(pc, "BatchAlreadyExists");
    });

    it("namespaces batch ids per manufacturer (no squatting)", async () => {
      const { pc, maker2, input } = await loadFixture(deployFixture);
      await expect(pc.connect(maker2).registerBatch(input)).to.not.be.reverted;
      expect((await pc.getAllBatchIds()).length).to.equal(2);
    });

    it("only manufacturers can register", async () => {
      const { pc, distributor, input } = await loadFixture(deployFixture);
      await expect(pc.connect(distributor).registerBatch({ ...input, batchNumber: "X" }))
        .to.be.revertedWithCustomError(pc, "AccessControlUnauthorizedAccount");
    });

    it("validates dates, quantity, root and fields", async () => {
      const { pc, maker, input } = await loadFixture(deployFixture);
      const now = await time.latest();
      const c = (o) => pc.connect(maker).registerBatch({ ...input, batchNumber: "V" + Math.random(), ...o });
      await expect(c({ expiresAt: now - 1 })).to.be.revertedWithCustomError(pc, "InvalidDates");
      await expect(c({ manufacturedAt: now + 30 * DAY })).to.be.revertedWithCustomError(pc, "InvalidDates");
      await expect(c({ quantity: 0 })).to.be.revertedWithCustomError(pc, "InvalidQuantity");
      await expect(c({ serialsRoot: ethers.ZeroHash })).to.be.revertedWithCustomError(pc, "EmptyField");
      await expect(c({ productName: "" })).to.be.revertedWithCustomError(pc, "EmptyField");
    });
  });

  describe("two-step custody handover", () => {
    it("escrows on send and moves custody only on accept", async () => {
      const { pc, maker, distributor, batchId } = await loadFixture(deployFixture);
      await expect(pc.connect(maker).createShipment(batchId, distributor, 40, "pallet A"))
        .to.emit(pc, "ShipmentCreated").withArgs(1, batchId, maker.address, distributor.address, 40);
      expect(await pc.holdings(batchId, maker)).to.equal(60n);
      expect(await pc.holdings(batchId, distributor)).to.equal(0n);

      await expect(pc.connect(distributor).acceptShipment(1, "seal intact")).to.emit(pc, "ShipmentAccepted");
      expect(await pc.holdings(batchId, distributor)).to.equal(40n);
      expect((await pc.getShipment(1)).status).to.equal(Ship.Accepted);

      const [holders, amounts] = await pc.getHolders(batchId);
      expect(holders).to.deep.equal([maker.address, distributor.address]);
      expect(amounts).to.deep.equal([60n, 40n]);
    });

    it("only the recipient can accept or reject", async () => {
      const { pc, maker, distributor, pharmacy, batchId } = await loadFixture(deployFixture);
      await pc.connect(maker).createShipment(batchId, distributor, 5, "");
      await expect(pc.connect(pharmacy).acceptShipment(1, "")).to.be.revertedWithCustomError(pc, "NotAuthorized");
      await expect(pc.connect(maker).rejectShipment(1, "x")).to.be.revertedWithCustomError(pc, "NotAuthorized");
    });

    it("reject returns stock to the sender and requires a reason", async () => {
      const { pc, maker, distributor, batchId } = await loadFixture(deployFixture);
      await pc.connect(maker).createShipment(batchId, distributor, 5, "");
      await expect(pc.connect(distributor).rejectShipment(1, "")).to.be.revertedWithCustomError(pc, "EmptyField");
      await pc.connect(distributor).rejectShipment(1, "cold chain broken: 14°C");
      expect(await pc.holdings(batchId, maker)).to.equal(100n);
      expect((await pc.getShipment(1)).status).to.equal(Ship.Rejected);
      await expect(pc.connect(distributor).acceptShipment(1, "")).to.be.revertedWithCustomError(pc, "ShipmentNotPending");
    });

    it("sender can cancel a pending shipment", async () => {
      const { pc, maker, distributor, batchId } = await loadFixture(deployFixture);
      await pc.connect(maker).createShipment(batchId, distributor, 5, "");
      await expect(pc.connect(distributor).cancelShipment(1)).to.be.revertedWithCustomError(pc, "NotAuthorized");
      await pc.connect(maker).cancelShipment(1);
      expect(await pc.holdings(batchId, maker)).to.equal(100n);
    });

    it("enforces supply-chain routes", async () => {
      const { pc, maker, distributor, pharmacy, patient, maker2, batchId } = await loadFixture(deployFixture);
      // manufacturer cannot ship straight to a pharmacy or an unlicensed wallet
      await expect(pc.connect(maker).createShipment(batchId, pharmacy, 1, "")).to.be.revertedWithCustomError(pc, "InvalidRecipient");
      await expect(pc.connect(maker).createShipment(batchId, patient, 1, "")).to.be.revertedWithCustomError(pc, "InvalidRecipient");
      await expect(pc.connect(maker).createShipment(batchId, maker2, 1, "")).to.be.revertedWithCustomError(pc, "InvalidRecipient");
      await expect(pc.connect(maker).createShipment(batchId, maker, 1, "")).to.be.revertedWithCustomError(pc, "InvalidRecipient");
      // distributor → pharmacy is fine
      await pc.connect(maker).createShipment(batchId, distributor, 3, "");
      await pc.connect(distributor).acceptShipment(1, "");
      await expect(pc.connect(distributor).createShipment(batchId, pharmacy, 3, "")).to.not.be.reverted;
    });

    it("cannot ship more than held", async () => {
      const { pc, maker, distributor, batchId } = await loadFixture(deployFixture);
      await expect(pc.connect(maker).createShipment(batchId, distributor, 101, ""))
        .to.be.revertedWithCustomError(pc, "InsufficientHoldings").withArgs(100, 101);
    });

    it("a suspended recipient cannot accept", async () => {
      const { pc, regulator, maker, distributor, batchId } = await loadFixture(deployFixture);
      await pc.connect(maker).createShipment(batchId, distributor, 5, "");
      await pc.connect(regulator).suspendParticipant(distributor);
      await expect(pc.connect(distributor).acceptShipment(1, "")).to.be.revertedWithCustomError(pc, "NotAuthorized");
    });

    it("records the full chain of custody", async () => {
      const f = await loadFixture(deployFixture);
      await stockPharmacy(f, 10);
      const kinds = (await f.pc.getHistory(f.batchId)).map((e) => Number(e.kind));
      expect(kinds).to.deep.equal([Kind.Registered, Kind.Shipped, Kind.Received, Kind.Shipped, Kind.Received]);
      expect((await f.pc.getShipmentsFor(f.distributor)).length).to.equal(2);
      expect((await f.pc.getShipmentsForBatch(f.batchId)).length).to.equal(2);
    });
  });

  describe("recall", () => {
    it("manufacturer can recall own batch; everyone sees it", async () => {
      const { pc, maker, batchId } = await loadFixture(deployFixture);
      await expect(pc.connect(maker).recallBatch(batchId, "Contamination found in QC retest"))
        .to.emit(pc, "BatchRecalled").withArgs(batchId, maker.address, "Contamination found in QC retest");
      const b = await pc.getBatch(batchId);
      expect(b.status).to.equal(Status.Recalled);
      expect(b.recallReason).to.equal("Contamination found in QC retest");
      expect(await pc.recallCount()).to.equal(1n);
    });

    it("regulator can recall any batch; others cannot; no double recall", async () => {
      const { pc, regulator, maker2, distributor, batchId } = await loadFixture(deployFixture);
      await expect(pc.connect(maker2).recallBatch(batchId, "x")).to.be.revertedWithCustomError(pc, "NotAuthorized");
      await expect(pc.connect(distributor).recallBatch(batchId, "x")).to.be.revertedWithCustomError(pc, "NotAuthorized");
      await pc.connect(regulator).recallBatch(batchId, "Regulatory order 2026-17");
      await expect(pc.connect(regulator).recallBatch(batchId, "again")).to.be.revertedWithCustomError(pc, "AlreadyRecalled");
    });

    it("freezes forward shipping but allows returns to the manufacturer", async () => {
      const f = await loadFixture(deployFixture);
      const { pc, maker, distributor, pharmacy, batchId } = f;
      await stockPharmacy(f, 10);
      await pc.connect(maker).recallBatch(batchId, "label error");
      await expect(pc.connect(maker).createShipment(batchId, distributor, 1, "")).to.be.revertedWithCustomError(pc, "BatchIsRecalled");
      await expect(pc.connect(pharmacy).createShipment(batchId, maker, 10, "recall return"))
        .to.emit(pc, "ShipmentCreated");
      await pc.connect(maker).acceptShipment(3, "returned for destruction");
      expect(await pc.holdings(batchId, maker)).to.equal(100n);
    });
  });

  describe("serial-level dispensing & clone detection", () => {
    it("verifies a genuine serial with its Merkle proof", async () => {
      const { pc, tree, serials, batchId } = await loadFixture(deployFixture);
      const s = serials[42];
      const [inBatch, dispensed] = await pc.verifySerial(batchId, s, proofFor(tree, s));
      expect(inBatch).to.equal(true);
      expect(dispensed).to.equal(false);
    });

    it("rejects a forged serial", async () => {
      const { pc, tree, serials, batchId } = await loadFixture(deployFixture);
      const [inBatch] = await pc.verifySerial(batchId, "PCM500-L001-999999", proofFor(tree, serials[0]));
      expect(inBatch).to.equal(false);
    });

    it("dispenses once and flags the clone on the second attempt", async () => {
      const f = await loadFixture(deployFixture);
      const { pc, pharmacy, tree, serials, batchId } = f;
      await stockPharmacy(f, 10);
      const s = serials[7];
      const proof = proofFor(tree, s);

      await expect(pc.connect(pharmacy).dispense(batchId, s, proof))
        .to.emit(pc, "SerialDispensed").withArgs(batchId, ethers.keccak256(ethers.toUtf8Bytes(s)), pharmacy.address);
      expect(await pc.holdings(batchId, pharmacy)).to.equal(9n);
      expect((await pc.getBatch(batchId)).dispensedCount).to.equal(1n);

      const [, dispensed, by] = await pc.verifySerial(batchId, s, proof);
      expect(dispensed).to.equal(true);
      expect(by).to.equal(pharmacy.address);

      await expect(pc.connect(pharmacy).dispense(batchId, s, proof))
        .to.be.revertedWithCustomError(pc, "SerialAlreadyDispensed");
    });

    it("refuses invalid proofs, non-pharmacies and pharmacies with no stock", async () => {
      const f = await loadFixture(deployFixture);
      const { pc, pharmacy, pharmacy2, distributor, tree, serials, batchId } = f;
      await stockPharmacy(f, 2);
      await expect(pc.connect(pharmacy).dispense(batchId, "FAKE-1", proofFor(tree, serials[0])))
        .to.be.revertedWithCustomError(pc, "InvalidSerialProof");
      await expect(pc.connect(distributor).dispense(batchId, serials[0], proofFor(tree, serials[0])))
        .to.be.revertedWithCustomError(pc, "AccessControlUnauthorizedAccount");
      await expect(pc.connect(pharmacy2).dispense(batchId, serials[0], proofFor(tree, serials[0])))
        .to.be.revertedWithCustomError(pc, "InsufficientHoldings");
    });

    it("blocks dispensing recalled or expired stock", async () => {
      const f = await loadFixture(deployFixture);
      const { pc, maker, pharmacy, tree, serials, batchId, input } = f;
      await stockPharmacy(f, 5);
      await time.increaseTo(input.expiresAt + 1);
      expect(await pc.isExpired(batchId)).to.equal(true);
      await expect(pc.connect(pharmacy).dispense(batchId, serials[0], proofFor(tree, serials[0])))
        .to.be.revertedWithCustomError(pc, "BatchIsExpired");
      await pc.connect(maker).recallBatch(batchId, "expired stock sweep");
      await expect(pc.connect(pharmacy).dispense(batchId, serials[0], proofFor(tree, serials[0])))
        .to.be.revertedWithCustomError(pc, "BatchIsRecalled");
    });

    it("scales: one 32-byte root commits 50 000 serials", async () => {
      const { pc, maker, input } = await loadFixture(deployFixture);
      const serials = makeSerials("BIG", 50_000);
      const tree = makeTree(serials);
      await pc.connect(maker).registerBatch({ ...input, batchNumber: "BIG", quantity: 50_000, serialsRoot: tree.root });
      const id = await pc.computeBatchId(maker, input.gtin, "BIG");
      const s = serials[31_337];
      const proof = proofFor(tree, s);
      expect(proof.length).to.be.lessThanOrEqual(16);
      const [inBatch] = await pc.verifySerial(id, s, proof);
      expect(inBatch).to.equal(true);
    });
  });

  describe("public reporting & stats", () => {
    it("anyone can report a suspicious product, even for unknown batch ids", async () => {
      const { pc, patient, batchId } = await loadFixture(deployFixture);
      await expect(pc.connect(patient).reportSuspicious(batchId, "Packaging font looks wrong"))
        .to.emit(pc, "CounterfeitReported");
      await pc.connect(patient).reportSuspicious(ethers.id("fake"), "QR leads to unknown batch");
      expect((await pc.getBatch(batchId)).reportCount).to.equal(1n);
      expect((await pc.getReports()).length).to.equal(2);
      await expect(pc.connect(patient).reportSuspicious(batchId, "")).to.be.revertedWithCustomError(pc, "EmptyField");
    });

    it("returns aggregate stats", async () => {
      const f = await loadFixture(deployFixture);
      await stockPharmacy(f, 3);
      const [batches, shipments, recalls, reports, participants] = await f.pc.stats();
      expect([batches, shipments, recalls, reports, participants]).to.deep.equal([1n, 2n, 0n, 0n, 7n]);
    });

    it("unknown batch lookups are safe", async () => {
      const { pc } = await loadFixture(deployFixture);
      const id = ethers.id("nope");
      expect(await pc.batchExists(id)).to.equal(false);
      const [inBatch] = await pc.verifySerial(id, "x", []);
      expect(inBatch).to.equal(false);
      await expect(pc.getShipment(99)).to.be.revertedWithCustomError(pc, "UnknownShipment");
    });
  });
});
