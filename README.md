# PharmaChain: Pharmaceutical Anti-Counterfeit Verification on the Blockchain

PharmaChain is a decentralised registry for medicine batches. Licensed manufacturers register batches on-chain. Custody moves from manufacturer to distributor to pharmacy through two-signature handovers. A recall is public and permanent. Anyone, patients included, can check a box from its QR code without a wallet.

| Brief requirement | How PharmaChain implements it |
|---|---|
| Manufacturer batch registration | `registerBatch`: product, GTIN, lot, dates, quantity, the **Merkle root of all box serials**, and the hash of the Certificate of Analysis |
| Batch & serial-number registry | One 32-byte Merkle root commits up to 50,000+ serials. Each box QR carries its own Merkle proof. |
| Pharmacy verification at reception | The incoming-shipment screen checks four things before the pharmacy signs for it: batch registered, manufacturer licensed, not recalled, not expired |
| Ownership handover distributor → pharmacy | Two steps: `createShipment` holds the boxes in escrow, then the receiver calls `acceptShipment` or `rejectShipment` (a reason is required) |
| Recall of faulty batches | `recallBatch` (by the manufacturer or any regulator) cannot be undone. It blocks forward shipping and dispensing, and returns to the manufacturer are still allowed. |
| Recall flag visible to everyone | The public verify page shows a red "RECALLED" verdict with the reason, the date and who issued the recall |
| Public verification page | Read-only RPC, so no wallet or account is needed. Verdicts: authentic, recalled, expired, not registered, serial not in batch, already dispensed (clone) |

### Beyond the brief
- **Clone detection:** each serial can be dispensed once across the whole network. If the same QR is scanned a second time, the result is `CLONE DETECTED`.
- **Document integrity:** only the keccak-256 fingerprint of the Certificate of Analysis is stored on-chain. Anyone can upload a file to check whether it matches the original.
- **Licensing model:** the admin appoints regulators, and regulators license manufacturers, distributors and pharmacies (OpenZeppelin `AccessControl` role admins). Regulators can also suspend and reinstate participants.
- **Supply-chain route rules:** a manufacturer ships only to distributors. A distributor ships to distributors or pharmacies. A pharmacy ships only to distributors. Anyone can return stock to the batch manufacturer.
- **Public counterfeit reports:** `reportSuspicious` works even for batch IDs that don't exist, so fake QR codes can be reported.
- **Live ledger feed, stock locations, printable QR labels and a camera QR scanner.**

---

## Quick start

Requirements: Node.js 18+ (tested on Node 20) and npm.

```bash
npm run setup      # installs contract + frontend dependencies
npm run demo       # starts a local chain, deploys, seeds demo data, opens the app
```

Open http://localhost:5173. To act as any participant, use the **account switcher** (top right). On the local chain it offers nine demo accounts, so you don't need MetaMask.

Step by step instead:

```bash
npm run chain          # terminal 1: local Hardhat blockchain on :8545
npm run deploy:local   # terminal 2: deploy the contract and write frontend/src/contracts/deployment.json
npm run seed           #             licence participants and create demo batches, shipments, recall, reports
npm run frontend       #             start the React app
```

```bash
npm test               # 34 contract tests
npm run gas            # tests with a gas report
npm run coverage       # Solidity coverage
```

### Scanning QR codes with a phone
1. Put the phone on the **same Wi-Fi** as the laptop. If macOS asks whether `node` may accept incoming connections, click **Allow**.
2. Open a batch's **Labels** page. The note at the top shows the address the QR codes point to, e.g. `http://192.168.1.16:5173`. It must not say `localhost`.
3. Scan a label with the phone camera. The phone opens the verify page and checks that box against the blockchain. The dev server forwards the request, so the phone never needs direct access to the chain.
4. Labels from an earlier run stop working after `npm run demo` restarts, because the chain is rebuilt with new random serials. Reopen the Labels page to get fresh codes.
5. On a network that blocks devices from reaching each other (some university or guest Wi-Fi), use a phone hotspot, or set `VITE_PUBLIC_URL` to a tunnel URL.

### Using MetaMask (optional)
1. In MetaMask, add the network: RPC `http://127.0.0.1:8545`, chain ID `31337`, symbol `ETH`. The app also offers to add it for you.
2. Import one of the Hardhat private keys printed by `npm run chain`. Account #2 is Atlas Pharma Labs (manufacturer), #6 is Pharmacie Al Amal (pharmacy), and so on.
3. After restarting the chain, go to MetaMask → Settings → Advanced → **Clear activity tab data**, so the nonces reset.

### Public testnet (Sepolia)
```bash
cp .env.example .env   # fill SEPOLIA_RPC_URL and DEPLOYER_PRIVATE_KEY (and ETHERSCAN_API_KEY to auto-verify)
npm run deploy:sepolia   # writes frontend/src/contracts/deployment.sepolia.json
npm run seed:sepolia     # optional: the same demo story, on the public testnet
```
The deployer account becomes the admin. `seed:sepolia` creates 8 participant wallets (keys saved in the git-ignored `.sepolia-wallets.json`, which you can import into MetaMask), tops each one up with a little of the admin's test ETH, and replays the demo supply chain. It needs about 0.0015 test ETH at today's fees, and running it again does nothing. Without it, appoint a regulator from the Regulator console and license participants from there.

The site picks its blockchain by where it runs: on `localhost` or a Wi-Fi address it uses the local chain (`deployment.json`), and on a hosted copy (Vercel, Netlify…) it uses `deployment.sepolia.json`. Set `VITE_DEPLOYMENT=local|sepolia` to force one.

---

## Demo walkthrough (about 5 minutes)

Seeded state: 4 batches, 7 licensed organisations, 9 shipments, 1 recall, 1 cold-chain rejection, 5 boxes dispensed, 2 public reports.

1. **Overview (public):** live on-chain activity feed, stats, and why a blockchain instead of a central database.
2. **Verify → `PCM-26A014`:** authentic batch, full chain of custody, where the stock is now, and the Certificate of Analysis. Click *Open document*, download it, and upload it through *Check a file* to see "authentic". Edit one character in the file and upload it again to see "altered".
3. **Verify → `AMX-26B007`:** big red **RECALLED** verdict with the reason. The timeline shows the pharmacy returning stock to the manufacturer.
4. **Verify → `fake batch`:** "Not registered, likely counterfeit".
5. **Switch to Atlas Pharma Labs → Register batch:** *Fill example*, then register. The app shows the Merkle root, the proof size and the gas saved. Then **Print QR labels**, and **Stock & shipments → Ship** 50 boxes to MedLogistics North.
6. **Switch to MedLogistics North → Stock & shipments:** reception checks. *Confirm receipt* of the new batch and *Reject* the pending ibuprofen ("cartons crushed"). Both events appear on the public timeline.
7. **Switch to Pharmacie Al Amal → Dispense:** *pick a random box*, then *Dispense*, then *scan the same box again*. The result is **CLONE DETECTED**.
8. **Switch to Regulator → Regulator console:** review the public reports, order a recall, license a new pharmacy, and suspend a participant.
9. Open a box QR from the labels page on a phone or another browser. It verifies the individual box because the Merkle proof travels inside the QR.

---

## Architecture

```mermaid
flowchart LR
  subgraph Off-chain
    M[Manufacturer serialisation<br/>serials + Merkle tree] -->|proof printed in QR| Box[(Box label)]
    CoA[Certificate of Analysis file] -->|keccak-256| H[doc hash]
  end
  subgraph Ethereum
    C[PharmaChain.sol<br/>roles · batches · custody · recalls · dispensing]
  end
  M -->|root| C
  H --> C
  Box -->|scan: batchId + serial + proof| V[Public verify page] -->|eth_call, no wallet| C
  D[Distributor / Pharmacy UI] -->|signed tx| C
  R[Regulator console] -->|licence · recall| C
```

- **`contracts/PharmaChain.sol`:** a single contract built on OpenZeppelin `AccessControl` and `MerkleProof`. It uses custom errors and emits an event for every state change. It also keeps a per-batch on-chain history array, so verifiers don't need an indexer.
- **`frontend/`:** React 18, TypeScript, Vite and ethers v6. Reads go through a read-only `JsonRpcProvider`, so the public pages work without a wallet. Writes use MetaMask or the local demo keys. The UI refreshes on every new block.
- **`scripts/`:** `deploy.js` writes the address and ABI to the frontend. `seed.js` builds a realistic supply chain. All organisation names are fictional.

### Key design decisions
| Decision | Why |
|---|---|
| **Merkle root instead of storing every serial** | Writing 50,000 serials at ~22k gas each would cost about 1.1 billion gas. A root is one storage slot, and a proof is ⌈log₂ n⌉ hashes (16 for 50,000 serials), small enough to fit in a QR code. |
| **Random, non-sequential serials** | They can't be guessed, which follows the approach of EU FMD serialisation schemes. |
| **Escrow during shipment** | Boxes leave the sender's balance when shipped and join the receiver's balance only after the receiver signs. Custody can never be in two places at once, and a refused delivery returns automatically. |
| **Batch ID = `keccak256(manufacturer, GTIN, lot)`** | Two manufacturers can't collide, and nobody can squat on another manufacturer's lot numbers. |
| **Recall is irreversible** | A tamper-evident system shouldn't let anyone quietly "un-recall" a batch. |
| **Serial stored as `keccak256(serial)` when dispensed** | Clones can be detected without publishing the full serial list. |
| **Only the hash of the CoA goes on-chain** | The document stays private and cheap to store, but any copy can be checked for tampering. |

### Security notes and limitations
- Hardhat demo keys are public. Never use them on a real network.
- On-chain data is public, so product, lot and participant names are visible. That is intended for a public registry.
- The blockchain proves the history wasn't edited. It cannot prove that a physical box matches its QR code. A counterfeiter can copy a genuine QR, which is why each serial can be dispensed only once and a second scan is flagged.
- In this demo the serial vault (the manufacturer's off-chain list) lives in the browser. In production it would be the manufacturer's serialisation system or IPFS, and each QR already carries its own proof.

## Project structure
```
contracts/PharmaChain.sol      smart contract
test/PharmaChain.test.js       34 tests (roles, registration, custody, recall, Merkle, clones, reports)
scripts/deploy.js | seed.js    deployment + demo data
frontend/src/lib/              chain access, wallet/state, serial vault & QR encoding
frontend/src/pages/            Overview, Verify, Batches, Manufacture, Inventory, Dispense, Regulator, Labels
```
