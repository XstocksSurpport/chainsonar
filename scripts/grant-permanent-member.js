const fs = require("fs");
const path = require("path");

const envPath = path.join(__dirname, "..", ".env.local");
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (!process.env[key]) process.env[key] = value;
  }
}

const membership = require("../membership");

const walletAddress = process.argv[2];
if (!walletAddress) {
  console.error("Usage: node scripts/grant-permanent-member.js <0xWallet>");
  process.exit(1);
}

membership
  .activatePermanentMembership({
    walletAddress,
    tier: "member",
    note: "永久会员 · 钱包手动开通"
  })
  .then(status => {
    console.log(JSON.stringify(status, null, 2));
  })
  .catch(error => {
    console.error(error.message || error);
    process.exit(1);
  });
