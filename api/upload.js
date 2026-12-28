// Go Fun — Pinata IPFS upload endpoint (Vercel serverless function).
// The Pinata JWT lives only in the Vercel environment variable PINATA_JWT.
// Never put the JWT in frontend code or in this repo.

const PINATA = "https://api.pinata.cloud";

function cleanJwt(raw) {
  if (!raw) return "";
  let jwt = String(raw).trim();
  // Tolerate common paste mistakes: surrounding quotes, "Bearer " prefix, whitespace/newlines.
  jwt = jwt.replace(/^["']|["']$/g, "").trim();
  jwt = jwt.replace(/^Bearer\s+/i, "").trim();
  jwt = jwt.replace(/\s+/g, "");
  return jwt;
}

// Pinata V3 upload (public network). Newer/scoped keys may pass
// testAuthentication yet lack the legacy pinFileToIPFS/pinJSONToIPFS
// scopes; V3 needs org:files:write instead. Returns a CID.
async function uploadV3(jwt, buffer, filename, contentType) {
  const form = new FormData();
  form.append("network", "public");
  form.append("file", new Blob([buffer], { type: contentType }), filename);
  form.append("name", filename);
  const res = await fetch("https://uploads.pinata.cloud/v3/files", {
    method: "POST",
    headers: { Authorization: `Bearer ${jwt}` },
    body: form,
  });
  const text = await res.text();
  if (!res.ok) {
    console.error("Pinata V3 upload failed", res.status, text.slice(0, 500));
    throw new Error(`Pinata V3 upload failed (${res.status}): ${text.slice(0, 300)}`);
  }
  const cid = JSON.parse(text)?.data?.cid;
  if (!cid) throw new Error("Pinata V3 upload returned no CID");
  return cid;
}

async function pinFile(jwt, buffer, filename, contentType) {
  const form = new FormData();
  form.append("file", new Blob([buffer], { type: contentType }), filename);
  form.append("pinataMetadata", JSON.stringify({ name: filename }));
  const res = await fetch(`${PINATA}/pinning/pinFileToIPFS`, {
    method: "POST",
    headers: { Authorization: `Bearer ${jwt}` },
    body: form,
  });
  const text = await res.text();
  if (res.ok) return JSON.parse(text);
  console.error("Pinata pinFileToIPFS failed, trying V3", res.status, text.slice(0, 500));
  try {
    return { IpfsHash: await uploadV3(jwt, buffer, filename, contentType) };
  } catch (v3err) {
    throw new Error(
      `Pinata file pin failed (${res.status}): ${text.slice(0, 200)} | ${v3err.message}`
    );
  }
}

async function pinJSON(jwt, json, name) {
  const res = await fetch(`${PINATA}/pinning/pinJSONToIPFS`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${jwt}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ pinataContent: json, pinataMetadata: { name } }),
  });
  const text = await res.text();
  if (res.ok) return JSON.parse(text);
  console.error("Pinata pinJSONToIPFS failed, trying V3", res.status, text.slice(0, 500));
  try {
    const buffer = Buffer.from(JSON.stringify(json), "utf8");
    return { IpfsHash: await uploadV3(jwt, buffer, name, "application/json") };
  } catch (v3err) {
    throw new Error(
      `Pinata JSON pin failed (${res.status}): ${text.slice(0, 200)} | ${v3err.message}`
    );
  }
}

export default async function handler(req, res) {
  const jwt = cleanJwt(process.env.PINATA_JWT);

  // Health/auth check: GET /api/upload -> verifies JWT against Pinata without exposing it.
  if (req.method === "GET") {
    if (!jwt) return res.status(503).json({ ok: false, error: "PINATA_JWT is not configured" });
    try {
      const r = await fetch(`${PINATA}/data/testAuthentication`, {
        headers: { Authorization: `Bearer ${jwt}` },
      });
      const text = await r.text();
      return res.status(r.ok ? 200 : 502).json({
        ok: r.ok,
        pinataStatus: r.status,
        detail: text.slice(0, 300),
      });
    } catch (err) {
      console.error("Pinata auth check failed", err);
      return res.status(502).json({ ok: false, error: String(err?.message || err) });
    }
  }

  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }
  if (!jwt) {
    return res.status(503).json({ error: "PINATA_JWT is not configured" });
  }

  try {
    const { image, name, symbol, description, links } = req.body || {};
    if (!image || typeof image !== "string" || !image.startsWith("data:")) {
      return res.status(400).json({ error: "image (base64 data URL) is required" });
    }
    const match = image.match(/^data:([^;]+);base64,(.+)$/);
    if (!match) return res.status(400).json({ error: "Invalid image data URL" });
    const contentType = match[1];
    const buffer = Buffer.from(match[2], "base64");
    if (buffer.length > 5 * 1024 * 1024) {
      return res.status(413).json({ error: "Image too large (max 5 MB)" });
    }
    const ext = contentType.split("/")[1]?.replace("jpeg", "jpg") || "png";
    const safeSymbol = String(symbol || "token").replace(/[^a-zA-Z0-9_-]/g, "");

    const imgPin = await pinFile(jwt, buffer, `${safeSymbol}.${ext}`, contentType);
    const imageUri = `ipfs://${imgPin.IpfsHash}`;

    const metadata = {
      name: name || safeSymbol,
      symbol: symbol || safeSymbol,
      description: description || "",
      // Attribution marker: Config 174 is shared with Moralume, so public
      // discovery (/api/launches) identifies Go Fun launches by this field.
      launchpad: "Go Fun",
      image: imageUri,
      ...(links && typeof links === "object" ? { links } : {}),
    };
    const metaPin = await pinJSON(jwt, metadata, `${safeSymbol}-metadata.json`);

    return res.status(200).json({
      metadataUri: `ipfs://${metaPin.IpfsHash}`,
      imageUri,
      imageGatewayUrl: `https://gateway.pinata.cloud/ipfs/${imgPin.IpfsHash}`,
    });
  } catch (err) {
    console.error("Upload failed", err);
    return res.status(502).json({ error: String(err?.message || err) });
  }
}

export const config = {
  api: { bodyParser: { sizeLimit: "8mb" } },
};
