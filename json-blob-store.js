const fsp = require("fs/promises");
const path = require("path");
const { projectRoot, dataFile, isVercel } = require("./storage-path");

const BLOB_PREFIX = "chainsonar-data";

function blobPathname(key) {
  return `${BLOB_PREFIX}/${key}`;
}

function hasBlobToken() {
  return Boolean(process.env.BLOB_READ_WRITE_TOKEN);
}

async function readLocalSeed(key) {
  const candidates = [path.join(projectRoot, key), dataFile(key)];
  for (const filePath of candidates) {
    try {
      const raw = await fsp.readFile(filePath, "utf8");
      return JSON.parse(raw);
    } catch {
      // try next
    }
  }
  return null;
}

async function readJson(key, fallback = null) {
  if (hasBlobToken()) {
    try {
      const { head } = require("@vercel/blob");
      const meta = await head(blobPathname(key), { token: process.env.BLOB_READ_WRITE_TOKEN });
      const response = await fetch(meta.url);
      if (!response.ok) throw new Error(`blob read failed ${response.status}`);
      return await response.json();
    } catch {
      const seed = (await readLocalSeed(key)) ?? fallback;
      if (seed != null) {
        await writeJson(key, seed);
        return seed;
      }
      return fallback;
    }
  }

  try {
    const raw = await fsp.readFile(dataFile(key), "utf8");
    return JSON.parse(raw);
  } catch {
    const seed = await readLocalSeed(key);
    return seed ?? fallback;
  }
}

async function writeJson(key, data) {
  const body = JSON.stringify(data, null, 2);
  if (hasBlobToken()) {
    const { put } = require("@vercel/blob");
    await put(blobPathname(key), body, {
      access: "private",
      allowOverwrite: true,
      token: process.env.BLOB_READ_WRITE_TOKEN,
      contentType: "application/json"
    });
    return;
  }
  await fsp.writeFile(dataFile(key), body, "utf8");
}

module.exports = {
  hasBlobToken,
  readJson,
  writeJson,
  isVercel
};
