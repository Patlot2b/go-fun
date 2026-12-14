// Vercel serverless endpoint: pins the original image and token metadata to IPFS.


async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed" });
  }
  const jwt = process.env.PINATA_JWT;
  if (!jwt) return res.status(500).json({ error: "PINATA_JWT is not configured in Vercel." });
  try {
    const body = req.body || {};
    const match = typeof body.image === "string" && body.image.match(/^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/=]+)$/);
    if (!match) return res.status(400).json({ error: "Unsupported image. Use PNG, JPG, WebP, or GIF." });
    const mime = match[1];
    const bytes = Buffer.from(match[2], "base64");
    if (!bytes.length || bytes.length > 4 * 1024 * 1024) return res.status(413).json({ error: "Image must be 4 MB or smaller." });
    const ext = mime === "image/jpeg" ? "jpg" : mime.split("/")[1];
    const form = new FormData();
    form.append("file", new Blob([bytes], { type: mime }), "token-image." + ext);
    form.append("pinataMetadata", JSON.stringify({ name: "Go Fun token image" }));
    const imageResponse = await fetch("https://api.pinata.cloud/pinning/pinFileToIPFS", { method: "POST", headers: { Authorization: "Bearer " + jwt }, body: form });
    const imageResult = await imageResponse.json().catch(() => ({}));
    if (!imageResponse.ok || !imageResult.IpfsHash) return res.status(502).json({ error: imageResult.error || imageResult.message || "Pinata image upload failed." });
    const metadata = Object.assign({}, body.metadata || {}, { image: "ipfs://" + imageResult.IpfsHash });
    const metadataResponse = await fetch("https://api.pinata.cloud/pinning/pinJSONToIPFS", {
      method: "POST",
      headers: { Authorization: "Bearer " + jwt, "Content-Type": "application/json" },
      body: JSON.stringify({ pinataContent: metadata, pinataMetadata: { name: "Go Fun token metadata" } })
    });
    const metadataResult = await metadataResponse.json().catch(() => ({}));
    if (!metadataResponse.ok || !metadataResult.IpfsHash) return res.status(502).json({ error: metadataResult.error || metadataResult.message || "Pinata metadata upload failed." });
    return res.status(200).json({ metadataUri: "ipfs://" + metadataResult.IpfsHash, imageUrl: "https://gateway.pinata.cloud/ipfs/" + imageResult.IpfsHash });
  } catch (error) {
    return res.status(500).json({ error: error && error.message ? error.message : "Upload failed." });
  }
}

module.exports = handler;
module.exports.config = { api: { bodyParser: { sizeLimit: "6mb" } } };
