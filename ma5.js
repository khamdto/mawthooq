const http = require('http');
const fs = require('fs');
const path = require('path');

const envPath = path.join(__dirname, '.env');
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/i);
    if (match && !process.env[match[1]]) {
      process.env[match[1]] = match[2].replace(/^["']|["']$/g, '');
    }
  }
}

const PORT = process.env.PORT || 3001;
const HOST = process.env.HOST || '0.0.0.0';
const API_KEY = process.env.GEMINI_API_KEY;
const SITE_URL = 'https://mawthooq.up.railway.app';

const FALLBACK_MODELS = [
  process.env.GEMINI_MODEL,
  'gemini-3.8-flash',
  'gemini-3.5-flash-lite',
  'gemini-3.6-flash'
].filter((m, idx, arr) => Boolean(m) && arr.indexOf(m) === idx);

function findExtensionZip() {
  const candidates = [
    path.join(__dirname, 'Mawthooq-extension.zip.zip'),
    path.join(__dirname, 'mawthooq-extension.zip'),
    path.join(__dirname, 'Mawthooq-extension.zip'),
    path.join(__dirname, 'extension.zip'),
    path.join(__dirname, 'public', 'mawthooq-extension.zip'),
    path.join(__dirname, 'public', 'Mawthooq-extension.zip.zip'),
    path.join(__dirname, 'extension', 'mawthooq-extension.zip')
  ];

  for (const candidate of candidates) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return candidate;
    }
  }

  try {
    const entries = fs.readdirSync(__dirname, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isFile() && /\.zip$/i.test(entry.name)) {
        return path.join(__dirname, entry.name);
      }
    }
  } catch {
    // Ignore directory read errors
  }

  return null;
}

function extractInteractionText(data) {
  if (typeof data?.output_text === 'string' && data.output_text.trim()) {
    return data.output_text;
  }

  const outputs = Array.isArray(data?.outputs) ? data.outputs : [];
  const outputTextParts = outputs
    .filter(item => item && (item.type === 'text' || typeof item.text === 'string'))
    .map(item => item.text || '')
    .filter(Boolean);
  if (outputTextParts.length) {
    return outputTextParts.join('');
  }

  const steps = Array.isArray(data?.steps) ? data.steps : [];
  const stepTextParts = steps
    .filter(step => step && (step.type === 'model_output' || step.type === 'text'))
    .map(step => {
      if (typeof step.text === 'string') return step.text;
      if (typeof step.output_text === 'string') return step.output_text;
      if (Array.isArray(step.content)) {
        return step.content.map(c => c.text || '').join('');
      }
      return '';
    })
    .filter(Boolean);

  return stepTextParts.join('');
}

async function callInteractionsWithFallback({ prompt, responseMimeType, responseSchema }) {
  const payload = {
    model: FALLBACK_MODELS[0],
    input: prompt,
    store: false,
    generation_config: {
      temperature: 0.15
    }
  };

  if (responseSchema) {
    payload.response_format = {
      type: 'text',
      mime_type: responseMimeType || 'application/json',
      schema: responseSchema
    };
  } else if (responseMimeType) {
    payload.response_format = {
      type: 'text',
      mime_type: responseMimeType
    };
  }

  let lastError = 'تعذر الاتصال بخدمة التحليل';
  let lastStatus = 500;
  const endpoint = 'https://generativelanguage.googleapis.com/v1beta/interactions';

  for (const modelName of FALLBACK_MODELS) {
    payload.model = modelName;

    for (let attempt = 0; attempt < 2; attempt++) {
      const googleRes = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': API_KEY
        },
        body: JSON.stringify(payload)
      });

      const data = await googleRes.json();
      if (googleRes.ok) {
        const text = extractInteractionText(data);
        return { ok: true, status: 200, text, modelUsed: modelName };
      }

      lastStatus = googleRes.status;
      lastError = data.error?.message || `خطأ من خدمة Gemini (${modelName})`;

      const isTemporarySpike =
        googleRes.status === 429 ||
        googleRes.status === 503 ||
        /high demand|overloaded|try again later|quota|unavailable/i.test(lastError);

      if (!isTemporarySpike) {
        return { ok: false, status: lastStatus, error: lastError };
      }

      if (attempt === 0) {
        await new Promise(resolve => setTimeout(resolve, 600));
      }
    }
  }

  return { ok: false, status: lastStatus, error: lastError };
}

const server = http.createServer(async (req, res) => {
  const pathname = new URL(req.url || '/', 'http://localhost').pathname;

  if (req.method === 'GET' && (pathname === '/' || pathname === '/maw5.html')) {
    const htmlPath = path.join(__dirname, 'maw5.html');
    if (!fs.existsSync(htmlPath)) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('maw5.html not found in this folder');
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return fs.createReadStream(htmlPath).pipe(res);
  }

  if (req.method === 'GET' && pathname === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(JSON.stringify({
      status: 'ok',
      service: 'Mawthooq CyberShield',
      apiConfigured: Boolean(API_KEY),
      defaultModel: FALLBACK_MODELS[0]
    }));
  }

  if (req.method === 'GET' && pathname === '/robots.txt') {
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end(`User-agent: *\nAllow: /\nSitemap: ${SITE_URL}/sitemap.xml\n`);
  }

  if (req.method === 'GET' && pathname === '/sitemap.xml') {
    res.writeHead(200, { 'Content-Type': 'application/xml; charset=utf-8' });
    return res.end(`<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url>
    <loc>${SITE_URL}/</loc>
    <changefreq>weekly</changefreq>
    <priority>1.0</priority>
  </url>
</urlset>`);
  }

  if (req.method === 'GET' && pathname === '/download-extension') {
    const zipPath = findExtensionZip();
    if (!zipPath) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Extension zip file not found in repository');
    }
    res.writeHead(200, {
      'Content-Type': 'application/zip',
      'Content-Disposition': 'attachment; filename="mawthooq-extension.zip"'
    });
    return fs.createReadStream(zipPath).pipe(res);
  }

  if (req.method === 'POST' && pathname === '/api/gemini') {
    if (!API_KEY) {
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'أضف GEMINI_API_KEY داخل ملف .env أولاً.' }));
    }

    let body = '';
    req.on('data', chunk => {
      body += chunk.toString();
      if (body.length > 1_000_000) req.destroy();
    });

    req.on('end', async () => {
      try {
        const { prompt, responseMimeType, responseSchema } = JSON.parse(body || '{}');
        const result = await callInteractionsWithFallback({ prompt, responseMimeType, responseSchema });

        if (!result.ok) {
          res.writeHead(result.status, { 'Content-Type': 'application/json; charset=utf-8' });
          return res.end(JSON.stringify({ error: result.error }));
        }

        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ text: result.text, modelUsed: result.modelUsed }));
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: err.message || 'تعذر الاتصال بخدمة التحليل' }));
      }
    });
    return;
  }

  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('Not found');
});

server.listen(PORT, HOST, () => {
  console.log(`Server running at http://${HOST}:${PORT}/maw5.html`);
});
