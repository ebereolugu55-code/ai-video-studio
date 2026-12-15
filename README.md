# Vivid Studio

Vivid Studio turns a still image and a written shot direction into an AI-generated video. The browser UI is served by a small Node.js server; the server keeps your Replicate API token out of the browser and submits the image-to-video job to Replicate.

## Run locally

1. Install Node.js 20 or newer.
2. Create a Replicate account and copy an API token from your account settings. Video generation is billed by the provider; check current model pricing before generating.
3. In a terminal, set the token and start the app:

   **macOS / Linux**

   ```sh
   REPLICATE_API_TOKEN=r8_your_token_here npm start
   ```

   **Windows PowerShell**

   ```powershell
   $env:REPLICATE_API_TOKEN = "r8_your_token_here"
   npm start
   ```

4. Open [http://127.0.0.1:3000](http://127.0.0.1:3000).
5. Upload a PNG, JPEG or WebP starting image (up to 8 MB), describe the action and camera movement, and select a 3–5 second clip length. Keep the page open while the provider processes the job; generation can take several minutes.
6. Preview the result and use **Download video** to save the MP4.

The default model is `wan-video/wan-2.1-i2v-480p`. It receives the uploaded image, prompt, frame count (49, 65 or 81), 16 FPS and 480p resolution. To use another compatible Replicate model, set `REPLICATE_MODEL=owner/model` before starting the server. The configured model must accept `image`, `prompt`, `num_frames`, `frames_per_second` and `resolution` inputs and return a video URL.

## Configuration and privacy

- `REPLICATE_API_TOKEN` is required and must only be set in the server environment. Never put it in `index.html`, a public repository, or a frontend setting.
- `REPLICATE_MODEL` is optional and defaults to `wan-video/wan-2.1-i2v-480p`.
- `PORT` is optional and defaults to `3000`; `HOST` defaults to `127.0.0.1`.
- The server listens on localhost by default. Do not expose it to the public internet without adding authentication, rate limiting, and request protections.
- Uploaded starting images are sent to Replicate's file API for generation. The app does not save projects or images to its own disk.
- The AI provider may retain uploaded files or generations according to its current policies. Avoid uploading sensitive images.
- This app generates the video through a hosted provider; without a valid API token and provider access, generation will not run.
