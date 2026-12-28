// Go Fun public launch discovery (Vercel serverless function).
//
// Go Fun currently launches through Ammora Config 174, but that Config is
// shared with Moralume, so filtering by Config alone would list hundreds of
// Moralume tokens. A launch is therefore public on Go Fun only when either:
//   1. it is one of the verified historical Go Fun launches below, or
//   2. its on-chain metadata carries launchpad: "Go Fun" (written by the
//      Go Fun create flow for every new launch).
// The Ammora Data API is the intended long-term indexer, but it was timing
// out when this was built (2026-12-29), so this endpoint scans the Factory's
// LaunchCreated events through the GIWA explorer and caches at the edge.

const FACTORY = "0x35353a2Dab7426EcCAe6f5FB267702a542ab68fA";
const TOPIC =
  "0x0d8c51804d67b6aa256e855176d3b6f5d0cc3657138b63947cc9eb5a1908d00a";
const EXPLORER = "https://sepolia-explorer.giwa.io";
const RPC = "https://sepolia-rpc.giwa.io";
const CONFIG_ID = 174n;
// First verified non-banned Go Fun launch block; scanning from here keeps
// the range bounded while still covering every Go Fun launch.
const START_BLOCK = 43916901;
const RANGE = 50000;

// Hidden launches are never listed publicly. The older duplicate
// Gofun $GOFUN (0xcd69…f2df) was hidden at the operator's request on
// 2026-12-29; only the newer Go Fun $GOFUN stays in Explore. The token
// itself is untouched on-chain.
const BANNED_TOKENS = new Set([
  "0x3f26967c5565b81d7cfbd7e9eeca3d7b58e00439",
  "0x738d3d6743b58183473ee3a082eea406a36c541b",
  "0x3aaa3e7afe859cb583f4705503c6e338796e217e",
  "0xcd69fd8eab2559e932c4c49538166a37e2c3f2df",
]);
const BANNED_CURVES = new Set([
  "0x94ecd66f897f36f38f6b421d1c935b149d814112",
  "0x9ca1ec7eeae66577096bdb4087988e5d38d2b13f",
]);

// Historical Go Fun launches created before metadata carried the
// launchpad marker. Verified from LaunchCreated events (Config 174,
// creator 0xf31188a5ee498e5d276782910e7d92711a08b543).
const KNOWN_LAUNCHES = [
  {
    name: "Go Fun",
    symbol: "GOFUN",
    token: "0xc954925a06ce5d9d118c76b7deb80fb6b1cba54b",
    curve: "0xae576e748d96fe6da3f8e1f76643b4e5b9041497",
    creator: "0xf31188a5ee498e5d276782910e7d92711a08b543",
    configId: "174",
    desc: "Only for fun",
    image: "ipfs://QmfEoLQ72q5amjTSVuDsXCEmxkGZHjFBjurMfhnuCkgKFi",
    block: 44047022,
  },
];
const KNOWN_CURVES = new Set(KNOWN_LAUNCHES.map((x) => x.curve.toLowerCase()));

function isBanned(token, curve) {
  return (
    BANNED_TOKENS.has(String(token || "").toLowerCase()) ||
    BANNED_CURVES.has(String(curve || "").toLowerCase())
  );
}

async function fetchJson(url, options = {}, timeoutMs = 15000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...options, signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

async function latestBlock() {
  const j = await fetchJson(RPC, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "eth_blockNumber",
      params: [],
    }),
  });
  const n = parseInt(j.result, 16);
  if (!Number.isFinite(n) || n <= 0) throw new Error("bad latest block");
  return n;
}

async function fetchRange(from, to, out) {
  const url =
    `${EXPLORER}/api?module=logs&action=getLogs&fromBlock=${from}` +
    `&toBlock=${to}&address=${FACTORY}&topic0=${TOPIC}`;
  const j = await fetchJson(url);
  const logs = Array.isArray(j.result) ? j.result : [];
  // The explorer caps a response at 1000 logs; split capped ranges so no
  // launch is silently dropped as activity grows.
  if (logs.length >= 1000 && to > from) {
    const mid = Math.floor((from + to) / 2);
    await fetchRange(from, mid, out);
    await fetchRange(mid + 1, to, out);
    return;
  }
  out.push(...logs);
}

function decodeLaunch(log) {
  const data = String(log.data || "").replace(/^0x/, "");
  if (data.length < 256) return null;
  const configId = BigInt("0x" + data.slice(0, 64));
  const stringOffset = Number(BigInt("0x" + data.slice(192, 256))) * 2;
  if (stringOffset + 64 > data.length) return null;
  const len = Number(BigInt("0x" + data.slice(stringOffset, stringOffset + 64)));
  const hex = data.slice(stringOffset + 64, stringOffset + 64 + len * 2);
  const metadataURI = Buffer.from(hex, "hex").toString("utf8");
  const topicAddr = (t) => "0x" + String(t || "").slice(-40).toLowerCase();
  return {
    token: topicAddr(log.topics?.[1]),
    curve: topicAddr(log.topics?.[2]),
    creator: topicAddr(log.topics?.[3]),
    configId,
    metadataURI,
    block: parseInt(log.blockNumber, 16),
  };
}

function parseInlineMeta(uri) {
  try {
    if (uri.startsWith("data:application/json;base64,")) {
      return JSON.parse(
        Buffer.from(uri.slice("data:application/json;base64,".length), "base64").toString("utf8")
      );
    }
    if (uri.startsWith("data:application/json,")) {
      const raw = uri.slice(uri.indexOf(",") + 1);
      return JSON.parse(raw.includes("%") ? decodeURIComponent(raw) : raw);
    }
  } catch (_) {}
  return null;
}

async function fetchMeta(uri) {
  const inline = parseInlineMeta(uri);
  if (inline) return inline;
  let url = null;
  if (uri.startsWith("ipfs://")) {
    url = "https://gateway.pinata.cloud/ipfs/" + uri.slice(7).replace(/^ipfs\//, "");
  } else if (uri.startsWith("https://")) {
    url = uri;
  }
  if (!url) return null;
  try {
    return await fetchJson(url, {}, 10000);
  } catch (_) {
    try {
      return await fetchJson(url.replace("gateway.pinata.cloud", "ipfs.io"), {}, 10000);
    } catch (_) {
      return null;
    }
  }
}

function isGoFunMeta(meta) {
  const lp = String(meta?.launchpad || "").trim().toLowerCase().replace(/\s+/g, "");
  return lp === "gofun";
}

export default async function handler(req, res) {
  if (req.method !== "GET") {
    return res.status(405).json({ error: "method not allowed" });
  }
  try {
    const latest = await latestBlock();
    const ranges = [];
    for (let f = START_BLOCK; f <= latest; f += RANGE) {
      ranges.push([f, Math.min(latest, f + RANGE - 1)]);
    }
    const logs = [];
    let idx = 0;
    async function worker() {
      while (idx < ranges.length) {
        const [from, to] = ranges[idx++];
        await fetchRange(from, to, logs);
      }
    }
    await Promise.all(Array.from({ length: 6 }, worker));

    const byCurve = new Map();
    for (const item of KNOWN_LAUNCHES) {
      if (!isBanned(item.token, item.curve)) {
        byCurve.set(item.curve.toLowerCase(), item);
      }
    }

    const candidates = [];
    for (const log of logs) {
      const ev = decodeLaunch(log);
      if (!ev || ev.configId !== CONFIG_ID) continue;
      if (isBanned(ev.token, ev.curve)) continue;
      if (KNOWN_CURVES.has(ev.curve)) continue;
      candidates.push(ev);
    }
    // Metadata decides attribution on the shared Config. Inline metadata
    // (the Moralume majority) parses locally; only ipfs/https metadata
    // needs a fetch.
    await Promise.all(
      candidates.map(async (ev) => {
        const meta = await fetchMeta(ev.metadataURI);
        if (!isGoFunMeta(meta)) return;
        byCurve.set(ev.curve, {
          name: typeof meta.name === "string" ? meta.name : "",
          symbol: typeof meta.symbol === "string" ? meta.symbol : "",
          token: ev.token,
          curve: ev.curve,
          creator: ev.creator,
          configId: ev.configId.toString(),
          desc: typeof meta.description === "string" ? meta.description : "",
          image: typeof meta.image === "string" ? meta.image : "",
          block: ev.block,
        });
      })
    );

    const items = [...byCurve.values()].sort((a, b) => b.block - a.block);
    res.setHeader(
      "Cache-Control",
      "public, s-maxage=300, stale-while-revalidate=1800"
    );
    return res.status(200).json({
      items,
      total: items.length,
      configId: CONFIG_ID.toString(),
      scannedToBlock: latest,
      source: "LaunchCreated event scan via GIWA explorer",
    });
  } catch (err) {
    console.error("launches discovery failed", err);
    // Still serve the verified historical launches so Explore is never
    // empty just because the explorer/RPC hiccuped.
    res.setHeader("Cache-Control", "public, s-maxage=60, stale-while-revalidate=600");
    const fallback = KNOWN_LAUNCHES.filter(
      (item) => !isBanned(item.token, item.curve)
    );
    return res.status(200).json({
      items: fallback,
      total: fallback.length,
      configId: CONFIG_ID.toString(),
      source: "known launches fallback",
      error: String(err?.message || err),
    });
  }
}

export const config = { maxDuration: 60 };
