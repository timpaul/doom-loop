# Doom Loop Submission Worker

A lightweight Cloudflare Worker that accepts track and mix submissions from Doom Loop (`POST`) and automatically opens a GitHub Pull Request adding the JSON file to `src/audio/community/`.

No GitHub account is required for submitters, and submissions up to 2 MB are supported.

## Setup & Deploy (~5 minutes)

### 1. Create a scoped GitHub token
1. Go to **GitHub → Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token**.
2. Set **Repository access** to **Only select repositories** → `timpaul/doom-loop`.
3. Under **Repository permissions**, grant:
   - **Contents**: Read and write
   - **Pull requests**: Read and write
4. Generate and copy the token.

### 2. Deploy the Worker
```bash
cd workers/submit
npm install
npx wrangler login
npx wrangler secret put GITHUB_TOKEN   # paste your fine-grained PAT
npm run deploy
```

Wrangler will output your Worker URL (e.g. `https://doom-loop-submit.<your-subdomain>.workers.dev`, or you can attach a custom domain like `submit.doomloop.cc` in Cloudflare).

### 3. Point Doom Loop at the Worker
Set `VITE_SUBMIT_ENDPOINT` in your `.env.production` (or build environment):

```env
VITE_SUBMIT_ENDPOINT=https://doom-loop-submit.<your-subdomain>.workers.dev
```

Then rebuild and deploy Doom Loop (`npm run deploy`).

> If `VITE_SUBMIT_ENDPOINT` is unset, Doom Loop falls back to downloading the `.json` file and opening a GitHub issue so the user can drag-and-drop it as an attachment.
