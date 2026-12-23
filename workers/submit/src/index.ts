interface Env {
  GITHUB_TOKEN: string;
  GITHUB_OWNER: string;
  GITHUB_REPO: string;
  GITHUB_BASE_BRANCH: string;
  ALLOWED_ORIGINS: string;
}

interface SubmissionRequest {
  kind: 'track' | 'mix';
  payload: Record<string, unknown>;
  licenseAccepted: boolean;
  website?: string; // honeypot
}

const MAX_BODY_BYTES = 2 * 1024 * 1024; // 2 MB
const GITHUB_API = 'https://api.github.com';

function isAllowedOrigin(origin: string, allowed: string[]): boolean {
  if (allowed.includes(origin)) return true;
  return /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
}

function getCorsHeaders(origin: string | null, allowedOriginsCsv: string): Record<string, string> {
  const allowed = allowedOriginsCsv
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);

  const allowOrigin = origin && isAllowedOrigin(origin, allowed) ? origin : allowed[0] || '*';
  return {
    'Access-Control-Allow-Origin': allowOrigin,
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Vary': 'Origin',
  };
}

function jsonResponse(
  data: unknown,
  status: number,
  corsHeaders: Record<string, string>
): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json',
      ...corsHeaders,
    },
  });
}

function slugify(name: string): string {
  const slug = name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 60);
  return slug || 'submission';
}

function utf8ToBase64(str: string): string {
  const bytes = new TextEncoder().encode(str);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

function randomSuffix(length = 4): string {
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, b => chars[b % chars.length]).join('');
}

function validateSubmission(body: SubmissionRequest): {
  valid: true;
  kind: 'track' | 'mix';
  name: string;
  author: string;
  ai: string;
  notes: string;
  summary: string;
  normalizedPayload: Record<string, unknown>;
} | { valid: false; error: string } {
  if (!body || (body.kind !== 'track' && body.kind !== 'mix')) {
    return { valid: false, error: 'Invalid submission kind.' };
  }
  if (body.licenseAccepted !== true) {
    return { valid: false, error: 'You must agree to the CC BY 4.0 license to submit.' };
  }
  if (!body.payload || typeof body.payload !== 'object') {
    return { valid: false, error: 'Missing submission payload.' };
  }

  if (body.kind === 'track') {
    const t = body.payload;
    if (typeof t.id !== 'string' || !t.id.trim()) {
      return { valid: false, error: 'Track is missing an id.' };
    }
    if (typeof t.name !== 'string' || !t.name.trim()) {
      return { valid: false, error: 'Track is missing a name.' };
    }
    if (!Array.isArray(t.sounds) || t.sounds.length === 0) {
      return { valid: false, error: 'Track must contain at least one sound.' };
    }
    const name = t.name.trim();
    const author = typeof t.author === 'string' ? t.author.trim() : '';
    const ai = typeof t.ai === 'string' ? t.ai : 'none';
    const notes = typeof t.notes === 'string' ? t.notes.trim() : '';
    return {
      valid: true,
      kind: 'track',
      name,
      author,
      ai,
      notes,
      summary: `${t.sounds.length} sound${t.sounds.length === 1 ? '' : 's'}`,
      normalizedPayload: t,
    };
  }

  // Mix submission
  const m = body.payload;
  if (m.type !== 'doom-loop-mix' || !m.mix || typeof m.mix !== 'object' || !Array.isArray(m.tracks)) {
    return { valid: false, error: 'Invalid mix payload.' };
  }
  const mixObj = m.mix as Record<string, unknown>;
  if (typeof mixObj.id !== 'string' || !mixObj.id.trim()) {
    return { valid: false, error: 'Mix is missing an id.' };
  }
  if (typeof mixObj.name !== 'string' || !mixObj.name.trim()) {
    return { valid: false, error: 'Mix is missing a name.' };
  }
  if (!Array.isArray(mixObj.items) || mixObj.items.length === 0) {
    return { valid: false, error: 'Mix must contain at least one track.' };
  }
  if (m.tracks.length === 0) {
    return { valid: false, error: 'Mix is missing bundled tracks.' };
  }
  const name = mixObj.name.trim();
  const author = typeof mixObj.author === 'string' ? mixObj.author.trim() : '';
  const notes = typeof mixObj.notes === 'string' ? mixObj.notes.trim() : '';
  return {
    valid: true,
    kind: 'mix',
    name,
    author,
    ai: 'calculated from tracks',
    notes,
    summary: `${mixObj.items.length} track${mixObj.items.length === 1 ? '' : 's'}`,
    normalizedPayload: m,
  };
}

async function githubRequest(
  env: Env,
  path: string,
  init: RequestInit = {}
): Promise<Response> {
  return fetch(`${GITHUB_API}${path}`, {
    ...init,
    headers: {
      'Accept': 'application/vnd.github+json',
      'Authorization': `Bearer ${env.GITHUB_TOKEN}`,
      'User-Agent': 'doom-loop-submit-worker',
      'X-GitHub-Api-Version': '2022-11-28',
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init.headers || {}),
    },
  });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const origin = request.headers.get('Origin');
    const corsHeaders = getCorsHeaders(origin, env.ALLOWED_ORIGINS || '*');

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders });
    }

    if (request.method !== 'POST') {
      return jsonResponse({ error: 'Method not allowed' }, 405, corsHeaders);
    }

    if (!env.GITHUB_TOKEN) {
      return jsonResponse({ error: 'Server is not configured for submissions.' }, 500, corsHeaders);
    }

    const contentLength = Number(request.headers.get('Content-Length') || '0');
    if (contentLength > MAX_BODY_BYTES) {
      return jsonResponse({ error: 'Submission is too large (max 2 MB).' }, 413, corsHeaders);
    }

    const rawText = await request.text();
    if (new TextEncoder().encode(rawText).byteLength > MAX_BODY_BYTES) {
      return jsonResponse({ error: 'Submission is too large (max 2 MB).' }, 413, corsHeaders);
    }

    let parsed: SubmissionRequest;
    try {
      parsed = JSON.parse(rawText) as SubmissionRequest;
    } catch {
      return jsonResponse({ error: 'Invalid JSON body.' }, 400, corsHeaders);
    }

    // Honeypot triggered: pretend it succeeded without creating a PR
    if (parsed.website && String(parsed.website).trim() !== '') {
      return jsonResponse({ ok: true }, 200, corsHeaders);
    }

    const validated = validateSubmission(parsed);
    if (!validated.valid) {
      return jsonResponse({ error: validated.error }, 400, corsHeaders);
    }

    const owner = env.GITHUB_OWNER;
    const repo = env.GITHUB_REPO;
    const baseBranch = env.GITHUB_BASE_BRANCH || 'main';

    try {
      // 1. Get base branch SHA
      const refRes = await githubRequest(env, `/repos/${owner}/${repo}/git/ref/heads/${baseBranch}`);
      if (!refRes.ok) {
        const err = await refRes.text();
        throw new Error(`Failed to read base branch: ${refRes.status} ${err}`);
      }
      const refData = (await refRes.json()) as { object: { sha: string } };
      const baseSha = refData.object.sha;

      // 2. Choose a non-colliding filename in src/audio/community/
      const baseSlug = slugify(validated.name);
      let fileName = `${baseSlug}.json`;
      const existingCheck = await githubRequest(
        env,
        `/repos/${owner}/${repo}/contents/src/audio/community/${fileName}?ref=${baseBranch}`
      );
      if (existingCheck.ok) {
        fileName = `${baseSlug}_${randomSuffix(4)}.json`;
      }
      const filePath = `src/audio/community/${fileName}`;

      // 3. Create submission branch
      const branchName = `submission/${validated.kind}-${baseSlug}-${randomSuffix(5)}`;
      const createBranchRes = await githubRequest(env, `/repos/${owner}/${repo}/git/refs`, {
        method: 'POST',
        body: JSON.stringify({
          ref: `refs/heads/${branchName}`,
          sha: baseSha,
        }),
      });
      if (!createBranchRes.ok) {
        const err = await createBranchRes.text();
        throw new Error(`Failed to create branch: ${createBranchRes.status} ${err}`);
      }

      // 4. Commit the JSON file to the new branch
      const formattedJson = JSON.stringify(validated.normalizedPayload, null, 2) + '\n';
      const commitRes = await githubRequest(env, `/repos/${owner}/${repo}/contents/${filePath}`, {
        method: 'PUT',
        body: JSON.stringify({
          message: `Add community ${validated.kind}: ${validated.name}`,
          content: utf8ToBase64(formattedJson),
          branch: branchName,
        }),
      });
      if (!commitRes.ok) {
        const err = await commitRes.text();
        throw new Error(`Failed to commit file: ${commitRes.status} ${err}`);
      }

      // 5. Open Pull Request
      const prTitle = `${validated.kind === 'track' ? 'Track' : 'Mix'} submission: ${validated.name}`;
      const prLines = [
        `Submitted directly from Doom Loop.`,
        '',
        `- **Type:** ${validated.kind === 'track' ? 'Track' : 'Mix'} (${validated.summary})`,
        `- **Name:** ${validated.name}`,
        `- **Author:** ${validated.author || '—'}`,
        ...(validated.kind === 'track' ? [`- **AI used:** ${validated.ai}`] : []),
        `- **File:** \`${filePath}\``,
        '',
        ...(validated.notes ? ['### Notes', '', validated.notes, ''] : []),
        `- [x] Submitted under the [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) license.`,
      ];

      const prRes = await githubRequest(env, `/repos/${owner}/${repo}/pulls`, {
        method: 'POST',
        body: JSON.stringify({
          title: prTitle,
          head: branchName,
          base: baseBranch,
          body: prLines.join('\n'),
        }),
      });
      if (!prRes.ok) {
        const err = await prRes.text();
        throw new Error(`Failed to create PR: ${prRes.status} ${err}`);
      }
      const prData = (await prRes.json()) as { html_url: string; number: number };

      return jsonResponse(
        {
          ok: true,
          prUrl: prData.html_url,
          prNumber: prData.number,
          fileName,
        },
        201,
        corsHeaders
      );
    } catch (err) {
      console.error('Submission error:', err);
      return jsonResponse(
        { error: 'Failed to submit. Please try again later.' },
        502,
        corsHeaders
      );
    }
  },
};
