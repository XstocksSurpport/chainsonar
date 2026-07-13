const path = require("path");
const os = require("os");

const projectRoot = __dirname;

function isVercel() {
  return Boolean(process.env.VERCEL);
}

function dataDir() {
  if (process.env.CHAIN_DATA_DIR) return process.env.CHAIN_DATA_DIR;
  if (isVercel()) return path.join(os.tmpdir(), "chainsonar-data");
  return projectRoot;
}

function dataFile(name) {
  return path.join(dataDir(), name);
}

module.exports = {
  projectRoot,
  dataDir,
  dataFile,
  isVercel
};
