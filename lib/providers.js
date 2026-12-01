const REPLICATE_API = "https://api.replicate.com/v1";
const MAX_PROVIDER_IMAGE_BYTES = 12 * 1024 * 1024;

function requireEnv(name) {
  const value = process.env[name];
  if (!value) throw new Error(`${name} belum diatur pada environment bot.`);
  return value;
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 90_000) {
  return fetch(url, { ...options, signal: AbortSignal.timeout(timeoutMs) });
}

async function responseError(response, service) {
  const detail = (await response.text()).slice(0, 500);
  throw new Error(`${service} mengembalikan ${response.status}: ${detail || response.statusText}`);
}

async function readImageResponse(response, service) {
  const declaredSize = Number(response.headers.get("content-length") || 0);
  if (declaredSize > MAX_PROVIDER_IMAGE_BYTES) throw new Error(`${service} menghasilkan gambar lebih dari 12 MB.`);
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > MAX_PROVIDER_IMAGE_BYTES) throw new Error(`${service} menghasilkan gambar lebih dari 12 MB.`);
    chunks.push(chunk);
  }
  if (!size) throw new Error(`${service} tidak mengembalikan gambar.`);
  return Buffer.concat(chunks);
}

export async function removeBackground(image, mimetype) {
  if (!["image/jpeg", "image/png", "image/webp"].includes(mimetype)) {
    throw new Error("remove.bg hanya menerima gambar JPEG, PNG, atau WebP.");
  }
  const form = new FormData();
  const extension = mimetype.split("/")[1];
  form.append("image_file", new Blob([image], { type: mimetype }), `image.${extension}`);
  form.append("size", "auto");
  const response = await fetchWithTimeout("https://api.remove.bg/v1.0/removebg", {
    method: "POST",
    headers: { "X-Api-Key": requireEnv("REMOVE_BG_API_KEY") },
    body: form,
  });
  if (!response.ok) await responseError(response, "remove.bg");
  return readImageResponse(response, "remove.bg");
}

async function uploadToReplicate(image, mimetype, token) {
  const form = new FormData();
  form.append("content", new Blob([image], { type: mimetype }), "input-image");
  const response = await fetchWithTimeout(`${REPLICATE_API}/files`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
    body: form,
  });
  if (!response.ok) await responseError(response, "Replicate file upload");
  const result = await response.json();
  if (typeof result.urls?.get !== "string") throw new Error("Replicate tidak mengembalikan URL media.");
  return result.urls.get;
}

async function runReplicateModel(model, input, token) {
  const response = await fetchWithTimeout(`${REPLICATE_API}/models/${model}/predictions`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      Prefer: "wait=60",
    },
    body: JSON.stringify({ input }),
  });
  if (!response.ok) await responseError(response, "Replicate");
  let prediction = await response.json();
  const deadline = Date.now() + 90_000;

  while (["starting", "processing"].includes(prediction.status)) {
    if (Date.now() >= deadline) throw new Error("Replicate terlalu lama memproses gambar. Coba lagi nanti.");
    if (!prediction.urls?.get) throw new Error("Replicate tidak mengembalikan status prediksi.");
    await new Promise((resolve) => setTimeout(resolve, 2000));
    const statusUrl = new URL(prediction.urls.get);
    if (statusUrl.origin !== new URL(REPLICATE_API).origin || !statusUrl.pathname.startsWith("/v1/predictions/")) {
      throw new Error("URL status prediksi Replicate tidak valid.");
    }
    const status = await fetchWithTimeout(statusUrl, {
      headers: { Authorization: `Bearer ${token}` },
      redirect: "error",
    });
    if (!status.ok) await responseError(status, "Replicate");
    prediction = await status.json();
  }
  if (prediction.status !== "succeeded") {
    throw new Error(`Replicate gagal memproses gambar${prediction.error ? `: ${prediction.error}` : "."}`);
  }

  const output = Array.isArray(prediction.output) ? prediction.output[0] : prediction.output;
  if (typeof output !== "string") throw new Error("Replicate tidak menghasilkan URL gambar.");
  return output;
}

async function downloadReplicateImage(url) {
  const parsed = new URL(url);
  if (parsed.protocol !== "https:" || !(parsed.hostname === "replicate.delivery" || parsed.hostname.endsWith(".replicate.delivery"))) {
    throw new Error("URL hasil gambar dari Replicate tidak valid.");
  }
  const response = await fetchWithTimeout(parsed, {}, 30_000);
  if (!response.ok) await responseError(response, "Unduhan hasil Replicate");
  return readImageResponse(response, "Replicate");
}

export async function generateImage(prompt) {
  const token = requireEnv("REPLICATE_API_TOKEN");
  const model = process.env.REPLICATE_IMAGE_MODEL || "black-forest-labs/flux-schnell";
  const url = await runReplicateModel(model, { prompt, aspect_ratio: "1:1", output_format: "jpg" }, token);
  return downloadReplicateImage(url);
}

export async function makeAnime(image, mimetype) {
  const token = requireEnv("REPLICATE_API_TOKEN");
  const model = process.env.REPLICATE_ANIME_MODEL || "black-forest-labs/flux-kontext-pro";
  const imageUrl = await uploadToReplicate(image, mimetype, token);
  const url = await runReplicateModel(model, {
    input_image: imageUrl,
    prompt: "Transform the subject into a clean anime illustration. Preserve the subject's identity, pose, and composition.",
    output_format: "jpg",
  }, token);
  return downloadReplicateImage(url);
}
