const fs = require("fs");
const path = require("path");
const hre = require("hardhat");

const OUT_DIR = path.join(__dirname, "..", "frontend", "src", "contracts");

async function main() {
  const [deployer] = await hre.ethers.getSigners();
  const { chainId } = await hre.ethers.provider.getNetwork();
  console.log(`Deploying PharmaChain to ${hre.network.name} (chainId ${chainId}) from ${deployer.address}`);

  const pc = await hre.ethers.deployContract("PharmaChain", [deployer.address]);
  await pc.waitForDeployment();
  const receipt = await pc.deploymentTransaction().wait();
  const address = await pc.getAddress();
  console.log(`PharmaChain deployed at ${address} (block ${receipt.blockNumber})`);

  const artifact = await hre.artifacts.readArtifact("PharmaChain");
  fs.mkdirSync(OUT_DIR, { recursive: true });
  // A fresh deployment invalidates any serials generated for a previous one.
  fs.writeFileSync(path.join(OUT_DIR, "seed-serials.json"), "{}\n");
  fs.writeFileSync(
    path.join(OUT_DIR, "deployment.json"),
    JSON.stringify(
      {
        network: hre.network.name,
        chainId: Number(chainId),
        address,
        deployBlock: receipt.blockNumber,
        deployedAt: new Date().toISOString(),
        // Public, key-less RPC shipped to the browser (never the private SEPOLIA_RPC_URL, which may contain an API key).
        rpcUrl:
          hre.network.name === "localhost" || hre.network.name === "hardhat"
            ? "http://127.0.0.1:8545"
            : process.env.PUBLIC_RPC_URL || "https://ethereum-sepolia-rpc.publicnode.com",
        abi: artifact.abi,
      },
      null,
      2
    )
  );
  console.log(`Wrote frontend/src/contracts/deployment.json`);
  if (!["localhost", "hardhat"].includes(hre.network.name)) {
    // Hosted copies of the site read this file (see frontend/src/lib/chain.ts); the laptop demo keeps using deployment.json.
    fs.copyFileSync(path.join(OUT_DIR, "deployment.json"), path.join(OUT_DIR, `deployment.${hre.network.name}.json`));
    console.log(`Wrote frontend/src/contracts/deployment.${hre.network.name}.json (used by the hosted website)`);
  }

  if (hre.network.name === "sepolia" && process.env.ETHERSCAN_API_KEY) {
    console.log("Waiting for confirmations before Etherscan verification…");
    await pc.deploymentTransaction().wait(5);
    await hre.run("verify:verify", { address, constructorArguments: [deployer.address] });
  }
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
