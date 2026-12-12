// Deploy SentimentOracle to GenLayer Studionet and take one demo reading.
//
// Studionet notes (learned deploying MilestoneJudge):
// - Transactions need explicit fees: estimate first, then pass
//   { distribution, feeValue } with the call.
// - The deployer key is read from ~/.genlayer-agent/key and never printed.
// - Test GEN only; if the balance is empty the account is topped up via
//   the studionet funding RPC (sim_fundAccount under the hood).
import { createAccount, createClient } from "genlayer-js";
import { studionet } from "genlayer-js/chains";
import { TransactionStatus } from "genlayer-js/types";
import { readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

const rawKey = readFileSync(join(homedir(), ".genlayer-agent", "key"), "utf8").trim();
const account = createAccount(rawKey.startsWith("0x") ? rawKey : `0x${rawKey}`);
const client = createClient({ chain: studionet, account });
console.log("deployer:", account.address);

let balance = await client.getBalance({ address: account.address });
console.log("balance (wei):", balance.toString());
if (balance < 10n ** 17n) {
  console.log("topping up test GEN...");
  await client.fundAccount({ address: account.address, amount: 10n ** 18n });
  balance = await client.getBalance({ address: account.address });
  console.log("balance after top-up (wei):", balance.toString());
}

async function waitAccepted(hash, label) {
  const receipt = await client.waitForTransactionReceipt({
    hash,
    status: TransactionStatus.ACCEPTED,
    retries: 60,
    interval: 5000,
  });
  console.log(label, "status:", receipt?.statusName ?? receipt?.status);
  return receipt;
}

// --- deploy -------------------------------------------------------------
const code = readFileSync(join(root, "contracts", "sentiment_oracle.py"), "utf8");
const deployFees = await client.estimateTransactionFees();
console.log("deploy feeValue (wei):", deployFees.feeValue.toString());
const deployHash = await client.deployContract({
  code,
  args: [],
  leaderOnly: false,
  fees: { distribution: deployFees.distribution, feeValue: deployFees.feeValue },
});
console.log("deploy tx:", deployHash);
const deployReceipt = await waitAccepted(deployHash, "deploy");
const contractAddress =
  deployReceipt?.data?.contract_address ??
  deployReceipt?.contractAddress ??
  deployReceipt?.to ??
  null;
console.log("contract address:", contractAddress);
if (!contractAddress) {
  console.log("receipt keys:", Object.keys(deployReceipt ?? {}));
  console.log(
    JSON.stringify(deployReceipt, (k, v) => (typeof v === "bigint" ? v.toString() : v)).slice(0, 3000),
  );
  process.exit(1);
}

// --- demo reading ---------------------------------------------------------
// Topic "Bitcoin", evidence = the English Wikipedia article: a stable,
// public, encyclopedic page. Whatever bucket consensus returns is the
// demo result; it is read back from chain state below.
const demo = {
  requestId: "demo-bitcoin-wikipedia",
  topic: "Bitcoin",
  evidenceUrl: "https://en.wikipedia.org/wiki/Bitcoin",
};
const demoFees = await client.estimateTransactionFeesForWrite({
  address: contractAddress,
  functionName: "submit_reading",
  args: [demo.requestId, demo.topic, demo.evidenceUrl],
});
console.log("demo feeValue (wei):", demoFees.feeValue.toString());
const demoHash = await client.writeContract({
  address: contractAddress,
  functionName: "submit_reading",
  args: [demo.requestId, demo.topic, demo.evidenceUrl],
  value: 0n,
  fees: { distribution: demoFees.distribution, feeValue: demoFees.feeValue },
});
console.log("demo tx:", demoHash);
await waitAccepted(demoHash, "demo");

// --- read back ------------------------------------------------------------
const sentiment = await client.readContract({
  address: contractAddress,
  functionName: "get_sentiment",
  args: [demo.requestId],
});
const record = await client.readContract({
  address: contractAddress,
  functionName: "get_record",
  args: [demo.requestId],
});
const total = await client.readContract({
  address: contractAddress,
  functionName: "get_total_readings",
  args: [],
});
console.log("demo sentiment:", sentiment);
console.log("demo record:", record);
console.log("total readings:", total.toString());

writeFileSync(
  join(root, "deployment.json"),
  JSON.stringify(
    {
      network: "studionet",
      chain_id: 61999,
      rpc: "https://studio.genlayer.com/api",
      contract_address: contractAddress,
      deploy_tx: deployHash,
      deployer: account.address,
      demo_reading: {
        request_id: demo.requestId,
        topic: demo.topic,
        evidence_url: demo.evidenceUrl,
        tx: demoHash,
        sentiment,
      },
      deployed_at: new Date().toISOString(),
    },
    null,
    2,
  ) + "\n",
);
console.log("wrote deployment.json");
