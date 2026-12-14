// Go Fun — Pinata IPFS upload endpoint (Vercel serverless function).
// The Pinata JWT lives only in the Vercel environment variable PINATA_JWT.
// Never put the JWT in frontend code or in this repo.

const PINATA = "https://api.pinata.cloud";

async function pinFile(jwt, buffer, filename, contentType) {
  const form = new FormData();
  form.append("file", new Blob([buffer], { type: contentType }), filename);
  form.append("pinataMetadata", JSON.stringify({ name: filename }));
  const res = await fetch(`${PINATA}/pinning/pinFileToIPFS`, {
    method: "POST",
    headers: { Authorization: `Bearer ${jwt}` },
    body: form,
  });
  if (!res.ok) throw new Error(`Pinata file pin failed: ${res.status} ${await res.text()}`);
  return res.json(); // { IpfsHash, PinSize, Timestamp }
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
  if (!res.ok) throw new Error(`Pinata JSON pin failed: ${res.status} ${await res.text()}`);
  return res.json();
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }
  const jwt = process.env.PINATA_JWT;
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
    return res.status(502).json({ error: String(err?.message || err) });
  }
}

export const config = {
  api: { bodyParser: { sizeLimit: "8mb" } },
};
