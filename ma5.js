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
const API_KEY = process.env.GEMINI_API_KEY;
const REQUEST_TIMEOUT_MS = 12000;

const FALLBACK_MODELS = [
  process.env.GEMINI_MODEL,
  'gemini-3.5-flash-lite',
  'gemini-3.8-flash',
  'gemini-3.6-flash'
].filter((m, idx, arr) => Boolean(m) && arr.indexOf(m) === idx);

function setCorsHeaders(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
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

async function fetchWithTimeout(url, options, timeoutMs = REQUEST_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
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
      try {
        const googleRes = await fetchWithTimeout(endpoint, {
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
          await new Promise(resolve => setTimeout(resolve, 400));
        }
      } catch (err) {
        lastStatus = 504;
        lastError = err.name === 'AbortError'
          ? `انتهت مهلة الطلب للنموذج (${modelName})`
          : (err.message || 'تعذر الاتصال بخدمة التحليل');
        if (attempt === 0) {
          await new Promise(resolve => setTimeout(resolve, 400));
        }
      }
    }
  }

  return { ok: false, status: lastStatus, error: lastError };
}

const server = http.createServer(async (req, res) => {
  setCorsHeaders(res);

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    return res.end();
  }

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

server.listen(PORT, () => {
  console.log(`Server running at http://localhost:${PORT}/maw5.html`);
});
