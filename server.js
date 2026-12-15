const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const { Readable } = require("node:stream");

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || "127.0.0.1";
const API_TOKEN = process.env.REPLICATE_API_TOKEN;
const MODEL = process.env.REPLICATE_MODEL || "wan-video/wan-2.1-i2v-480p";
const MAX_BODY_BYTES = 12 * 1024 * 1024;
const MIME_TYPES = {
  "/": "text/html; charset=utf-8",
  "/index.html": "text/html; charset=utf-8",
  "/favicon.svg": "image/svg+xml",
  "/README.md": "text/markdown; charset=utf-8"
};
const root = __dirname;

function sendJson(response, status, data) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff"
  });
  response.end(JSON.stringify(data));
}

async function readJson(request) {
  const chunks = [];
  let length = 0;
  for await (const chunk of request) {
    length += chunk.length;
    if (length > MAX_BODY_BYTES) {
      const error = new Error("Request is too large. Use an image smaller than 8 MB.");
      error.statusCode = 413;
      throw error;
    }
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    const error = new Error("Request body must be valid JSON.");
    error.statusCode = 400;
    throw error;
  }
}

function apiErrorMessage(payload, fallback) {
  if (typeof payload?.detail === "string") return payload.detail;
  if (typeof payload?.error === "string") return payload.error;
  if (typeof payload?.title === "string") return payload.title;
  return fallback;
}

async function replicateRequest(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: {
      Authorization: `Bearer ${API_TOKEN}`,
      ...(options.headers || {})
    }
  });
  const text = await response.text();
  let payload;
  try {
    payload = text ? JSON.parse(text) : {};
  } catch {
    payload = {};
  }
  if (!response.ok) {
    const error = new Error(apiErrorMessage(payload, `AI provider request failed (${response.status}).`));
    error.statusCode = response.status >= 500 ? 502 : 400;
    throw error;
  }
  return payload;
}

function getImageData(dataUrl) {
  const match = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(dataUrl || "");
  if (!match) {
    const error = new Error("Upload a valid PNG, JPEG or WebP starting image.");
    error.statusCode = 400;
    throw error;
  }
  const image = Buffer.from(match[2], "base64");
  if (!image.length || image.length > 8 * 1024 * 1024) {
    const error = new Error("Image must be smaller than 8 MB.");
    error.statusCode = 413;
    throw error;
  }
  return { image, contentType: match[1] };
}

function validateModel() {
  const parts = MODEL.split("/");
  if (parts.length !== 2 || parts.some((part) => !/^[a-zA-Z0-9._-]+$/.test(part))) {
    throw new Error("REPLICATE_MODEL must use the owner/model format.");
  }
  return parts;
}

async function createGeneration(body) {
  if (!API_TOKEN) {
    const error = new Error("Generation is not configured. Set REPLICATE_API_TOKEN on the server and restart it.");
    error.statusCode = 503;
    throw error;
  }
  if (typeof body.prompt !== "string" || !body.prompt.trim() || body.prompt.length > 1000) {
    const error = new Error("Scene direction must be between 1 and 1000 characters.");
    error.statusCode = 400;
    throw error;
  }
  const duration = Number(body.duration);
  if (![3, 4, 5].includes(duration)) {
    const error = new Error("Choose a clip length of 3, 4 or 5 seconds.");
    error.statusCode = 400;
    throw error;
  }
  const { image, contentType } = getImageData(body.image);
  const extension = contentType === "image/jpeg" ? "jpg" : contentType.slice("image/".length);
  const form = new FormData();
  form.append("content", new Blob([image], { type: contentType }), `starting-frame.${extension}`);
  const file = await replicateRequest("https://api.replicate.com/v1/files", {
    method: "POST",
    body: form
  });
  const imageUrl = file.urls?.get;
  if (typeof imageUrl !== "string" || !imageUrl.startsWith("https://")) {
    throw new Error("The AI provider did not return a usable uploaded-image URL.");
  }

  const [owner, model] = validateModel();
  const styles = ["Cinematic", "Photorealistic", "Dreamlike", "Vintage film"];
  const style = styles.includes(body.style) ? body.style : "Cinematic";
  const prompt = `${style} film style. ${body.prompt.trim()}`;
  const prediction = await replicateRequest(
    `https://api.replicate.com/v1/models/${encodeURIComponent(owner)}/${encodeURIComponent(model)}/predictions`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        input: {
          image: imageUrl,
          prompt,
          num_frames: duration * 16 + 1,
          frames_per_second: 16,
          resolution: "480p"
        }
      })
    }
  );
  if (!prediction.id) throw new Error("The AI provider did not return a generation ID.");
  return { id: prediction.id, status: prediction.status || "starting" };
}

async function getGeneration(id) {
  if (!API_TOKEN) {
    const error = new Error("Generation is not configured. Set REPLICATE_API_TOKEN on the server and restart it.");
    error.statusCode = 503;
    throw error;
  }
  if (!/^[a-zA-Z0-9_-]{1,100}$/.test(id)) {
    const error = new Error("Invalid generation ID.");
    error.statusCode = 400;
    throw error;
  }
  const prediction = await replicateRequest(`https://api.replicate.com/v1/predictions/${encodeURIComponent(id)}`);
  const output = Array.isArray(prediction.output) ? prediction.output : [prediction.output];
  const videoUrl = output.find((item) => typeof item === "string" && item.startsWith("https://")) || null;
  return {
    id: prediction.id,
    status: prediction.status,
    videoUrl: prediction.status === "succeeded" ? videoUrl : null,
    error: prediction.status === "failed" || prediction.status === "canceled"
      ? (prediction.error || "The AI provider could not complete this generation.")
      : null
  };
}

async function downloadGeneration(id, response) {
  const generation = await getGeneration(id);
  if (generation.status !== "succeeded" || !generation.videoUrl) {
    const error = new Error("This generation does not have a downloadable video yet.");
    error.statusCode = 409;
    throw error;
  }
  const video = await fetch(generation.videoUrl);
  if (!video.ok || !video.body) {
    const error = new Error("The generated video could not be downloaded from the provider.");
    error.statusCode = 502;
    throw error;
  }
  response.writeHead(200, {
    "Content-Type": video.headers.get("content-type") || "video/mp4",
    "Content-Disposition": 'attachment; filename="vivid-cinematic-video.mp4"',
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff"
  });
  return Readable.fromWeb(video.body).pipe(response);
}

const server = http.createServer(async (request, response) => {
  const url = new URL(request.url, `http://${request.headers.host || "localhost"}`);
  try {
    if (request.method === "GET" && url.pathname === "/api/health") {
      return sendJson(response, 200, { configured: Boolean(API_TOKEN), model: MODEL });
    }
    if (request.method === "POST" && url.pathname === "/api/generations") {
      const body = await readJson(request);
      return sendJson(response, 202, await createGeneration(body));
    }
    const generationMatch = /^\/api\/generations\/([^/]+)$/.exec(url.pathname);
    if (request.method === "GET" && generationMatch) {
      if (generationMatch[1].endsWith(".mp4")) {
        const id = generationMatch[1].slice(0, -4);
        await downloadGeneration(decodeURIComponent(id), response);
        return;
      }
      return sendJson(response, 200, await getGeneration(decodeURIComponent(generationMatch[1])));
    }
    if (request.method === "GET" && Object.hasOwn(MIME_TYPES, url.pathname)) {
      const filePath = path.join(root, url.pathname === "/" ? "index.html" : url.pathname.slice(1));
      const content = await fs.promises.readFile(filePath);
      response.writeHead(200, {
        "Content-Type": MIME_TYPES[url.pathname],
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "no-cache"
      });
      return response.end(content);
    }
    return sendJson(response, 404, { error: "Not found." });
  } catch (error) {
    const status = Number.isInteger(error.statusCode) ? error.statusCode : 500;
    if (status >= 500) console.error("Request failed:", error.message);
    return sendJson(response, status, { error: error.message || "An unexpected server error occurred." });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`Vivid Studio running at http://${HOST}:${PORT}`);
  console.log(`Replicate model: ${MODEL}`);
  if (!API_TOKEN) console.log("Set REPLICATE_API_TOKEN to enable AI video generation.");
});
