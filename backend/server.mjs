import http from 'node:http';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createDatabase, publicUser } from './db.mjs';
import { createToken, hashPassword, validatePassword, verifyPassword, verifyToken } from './auth.mjs';
import { runMl } from './ml.mjs';

const moduleDir = fileURLToPath(new URL('.', import.meta.url));
const defaultRoot = resolve(moduleDir, '..');

function loadEnv(path) {
  if (!existsSync(path)) return;
  for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#') || !trimmed.includes('=')) continue;
    const index = trimmed.indexOf('=');
    const key = trimmed.slice(0, index).trim();
    const value = trimmed.slice(index + 1).trim().replace(/^['"]|['"]$/g, '');
    if (!(key in process.env)) process.env[key] = value;
  }
}

const json = (res, status, body) => {
  const encoded = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(encoded),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
    'referrer-policy': 'same-origin',
  });
  res.end(encoded);
};

function parseBody(req, maxBytes = 4_000_000) {
  return new Promise((resolveBody, reject) => {
    let data = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => {
      data += chunk;
      if (data.length > maxBytes) {
        req.destroy();
        reject(new Error('Request is too large.'));
      }
    });
    req.on('end', () => {
      try {
        resolveBody(data ? JSON.parse(data) : {});
      } catch {
        reject(new Error('Request body must be valid JSON.'));
      }
    });
    req.on('error', reject);
  });
}

function validSymbol(value) {
  return typeof value === 'string' && /^[A-Z0-9.-]{1,20}$/.test(value.toUpperCase());
}

function processedCsvSymbols(processedDataRoot) {
  if (!existsSync(processedDataRoot)) return [];
  return readdirSync(processedDataRoot, { withFileTypes: true })
    .filter((entry) => entry.isFile() && extname(entry.name).toLowerCase() === '.csv')
    .map((entry) => basename(entry.name, extname(entry.name)).trim().toUpperCase())
    .filter(validSymbol)
    .sort((a, b) => a.localeCompare(b));
}

function modelSymbols(modelRoot, processedDataRoot) {
  const folders = {
    lstm: { path: join(modelRoot, 'lstm'), file: 'LSTM_model.keras' },
    arima: { path: join(modelRoot, 'arima'), file: 'ARIMA_model.pkl' },
  };
  const dataSymbols = new Set(processedCsvSymbols(processedDataRoot));
  const map = new Map();

  for (const [type, config] of Object.entries(folders)) {
    if (!existsSync(config.path)) continue;
    for (const symbol of readdirSync(config.path, { withFileTypes: true })) {
      if (!symbol.isDirectory() || !validSymbol(symbol.name)) continue;
      if (!existsSync(join(config.path, symbol.name, config.file))) continue;
      const entry = map.get(symbol.name) || {
        symbol: symbol.name,
        lstm: false,
        arima: false,
        data: dataSymbols.has(symbol.name),
      };
      entry[type] = true;
      map.set(symbol.name, entry);
    }
  }

  return [...map.values()].sort((a, b) => a.symbol.localeCompare(b.symbol));
}

function validateCsv(csvText) {
  if (typeof csvText !== 'string' || csvText.length < 20) return 'CSV data is empty.';
  const lines = csvText.trim().split(/\r?\n/);
  const headers = lines[0].toLowerCase().split(',').map((value) => value.trim().replace(/^['"]|['"]$/g, ''));
  if (!headers.includes('close') && !headers.includes('ltp')) return 'CSV must contain a close or LTP column.';
  if (lines.length < 62) return 'At least 61 historical rows are required for LSTM prediction.';
  return null;
}

function mime(path) {
  return ({
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
  })[extname(path)] || 'application/octet-stream';
}

export function createApp(options = {}) {
  const rootDir = resolve(options.rootDir || defaultRoot);
  loadEnv(join(rootDir, '.env'));

  const frontendDir = join(rootDir, 'frontend');
  const modelRoot = join(rootDir, 'models');
  const dataRoot = join(rootDir, 'data');
  const processedDataRoot = join(dataRoot, 'processed');

  mkdirSync(dataRoot, { recursive: true });
  mkdirSync(processedDataRoot, { recursive: true });

  const secret = options.tokenSecret || process.env.TOKEN_SECRET || 'development-only-change-this-secret-now';
  const db = createDatabase(options.dbPath || join(dataRoot, 'nepse.db'), {
    name: process.env.ADMIN_NAME,
    email: process.env.ADMIN_EMAIL || 'admin@nepse.local',
    password: process.env.ADMIN_PASSWORD || 'Admin@123',
  });

  const mlOptions = {
    pythonBin: options.pythonBin || process.env.PYTHON_BIN || (process.platform === 'win32' ? '.venv\\Scripts\\python.exe' : 'python3'),
    scriptPath: join(rootDir, 'ml', 'predict_cli.py'),
    rootDir,
  };

  const attempts = new Map();
  const getCompanies = () => modelSymbols(modelRoot, processedDataRoot);
  const getProcessedSymbols = () => processedCsvSymbols(processedDataRoot);

  const authenticate = (req) => {
    const header = req.headers.authorization || '';
    return verifyToken(header.startsWith('Bearer ') ? header.slice(7) : '', secret);
  };

  const requireUser = (req, res, role) => {
    const user = authenticate(req);
    if (!user) {
      json(res, 401, { error: 'Please sign in to continue.' });
      return null;
    }
    if (role && user.role !== role) {
      json(res, 403, { error: 'Administrator access is required.' });
      return null;
    }
    return user;
  };

  const handler = async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const route = url.pathname;

    try {
      if (req.method === 'GET' && route === '/api/health') {
        return json(res, 200, {
          status: 'ok',
          models: getCompanies().length,
          processedDatasets: getProcessedSymbols().length,
          time: new Date().toISOString(),
        });
      }

      if (req.method === 'POST' && route === '/api/auth/register') {
        const body = await parseBody(req);
        const name = String(body.name || '').trim();
        const email = String(body.email || '').trim().toLowerCase();

        if (name.length < 2 || !/^\S+@\S+\.\S+$/.test(email) || !validatePassword(body.password)) {
          return json(res, 400, {
            error: 'Enter a valid name, email, and password with 8+ characters, upper/lowercase letters, and a number.',
          });
        }

        try {
          const result = db.prepare(`INSERT INTO users(name,email,password_hash,role) VALUES(?,?,?,'user')`)
            .run(name, email, hashPassword(body.password));
          const user = publicUser(db.prepare('SELECT * FROM users WHERE id=?').get(result.lastInsertRowid));
          return json(res, 201, { user, token: createToken(user, secret) });
        } catch (error) {
          if (String(error).includes('UNIQUE')) {
            return json(res, 409, { error: 'An account with this email already exists.' });
          }
          throw error;
        }
      }

      if (req.method === 'POST' && route === '/api/auth/login') {
        const ip = req.socket.remoteAddress || 'unknown';
        const record = attempts.get(ip) || { count: 0, reset: Date.now() + 15 * 60_000 };
        if (Date.now() > record.reset) {
          record.count = 0;
          record.reset = Date.now() + 15 * 60_000;
        }
        if (record.count >= 12) {
          return json(res, 429, { error: 'Too many login attempts. Try again later.' });
        }

        const body = await parseBody(req);
        const userRow = db.prepare('SELECT * FROM users WHERE email=? COLLATE NOCASE')
          .get(String(body.email || '').trim());

        if (!userRow || !verifyPassword(String(body.password || ''), userRow.password_hash)) {
          record.count += 1;
          attempts.set(ip, record);
          return json(res, 401, { error: 'Incorrect email or password.' });
        }

        attempts.delete(ip);
        const user = publicUser(userRow);
        return json(res, 200, { user, token: createToken(user, secret) });
      }

      if (req.method === 'GET' && route === '/api/me') {
        const auth = requireUser(req, res);
        if (!auth) return;
        const user = publicUser(db.prepare('SELECT * FROM users WHERE id=?').get(auth.sub));
        return user
          ? json(res, 200, { user })
          : json(res, 401, { error: 'Account was not found.' });
      }

      if (req.method === 'GET' && route === '/api/companies') {
        if (!requireUser(req, res)) return;
        const search = String(url.searchParams.get('search') || '').toUpperCase();
        const allCompanies = getCompanies();
        const companies = allCompanies.filter((item) => item.symbol.includes(search)).slice(0, 500);
        return json(res, 200, { companies, total: allCompanies.length });
      }

      if (req.method === 'GET' && route === '/api/dashboard') {
        const auth = requireUser(req, res);
        if (!auth) return;
        const symbols = getCompanies();
        const recent = db.prepare('SELECT id,symbol,current_price,predicted_price,best_model,market_state,created_at FROM predictions WHERE user_id=? ORDER BY id DESC LIMIT 6')
          .all(auth.sub);
        const count = db.prepare('SELECT COUNT(*) AS count FROM predictions WHERE user_id=?').get(auth.sub).count;

        return json(res, 200, {
          modelCoverage: {
            companies: symbols.length,
            lstm: symbols.filter((item) => item.lstm).length,
            arima: symbols.filter((item) => item.arima).length,
            datasets: getProcessedSymbols().length,
          },
          predictionCount: count,
          recent,
        });
      }

      if (req.method === 'POST' && route === '/api/predictions') {
        const auth = requireUser(req, res);
        if (!auth) return;
        const body = await parseBody(req);
        const symbol = String(body.symbol || '').toUpperCase();
        const horizon = Math.max(1, Math.min(7, Number(body.horizon) || 1));

        if (!validSymbol(symbol)) return json(res, 400, { error: 'Select a valid company symbol.' });
        if (!getCompanies().some((item) => item.symbol === symbol)) {
          return json(res, 404, { error: `No trained model was found for ${symbol}.` });
        }

        const result = await runMl(mlOptions, { action: 'predict', symbol, horizon });
        db.prepare(`INSERT INTO predictions(user_id,symbol,current_price,predicted_price,best_model,market_state,result_json) VALUES(?,?,?,?,?,?,?)`)
          .run(
            auth.sub,
            symbol,
            result.currentPrice ?? null,
            result.selectedPrediction ?? null,
            result.bestModel ?? null,
            result.market?.state ?? null,
            JSON.stringify(result),
          );
        return json(res, 200, result);
      }

      if (req.method === 'POST' && route === '/api/analysis') {
        if (!requireUser(req, res)) return;
        const body = await parseBody(req);
        const symbol = String(body.symbol || '').toUpperCase();
        if (!validSymbol(symbol)) return json(res, 400, { error: 'Select a valid company symbol.' });
        return json(res, 200, await runMl(mlOptions, { action: 'analyze', symbol }));
      }

      if (req.method === 'GET' && route === '/api/predictions/history') {
        const auth = requireUser(req, res);
        if (!auth) return;
        const rows = db.prepare('SELECT id,symbol,current_price,predicted_price,best_model,market_state,created_at FROM predictions WHERE user_id=? ORDER BY id DESC LIMIT 100')
          .all(auth.sub);
        return json(res, 200, { predictions: rows });
      }

      if (req.method === 'GET' && /^\/api\/predictions\/\d+$/.test(route)) {
        const auth = requireUser(req, res);
        if (!auth) return;
        const id = Number(route.split('/').pop());
        const row = db.prepare("SELECT * FROM predictions WHERE id=? AND (user_id=? OR ?='admin')")
          .get(id, auth.sub, auth.role);
        return row
          ? json(res, 200, JSON.parse(row.result_json))
          : json(res, 404, { error: 'Prediction was not found.' });
      }

      if (req.method === 'GET' && route === '/api/admin/status') {
        if (!requireUser(req, res, 'admin')) return;
        const symbols = getCompanies();
        const processedSymbols = getProcessedSymbols();
        const users = db.prepare('SELECT COUNT(*) AS count FROM users').get().count;
        const predictions = db.prepare('SELECT COUNT(*) AS count FROM predictions').get().count;

        return json(res, 200, {
          users,
          predictions,
          importedDatasets: processedSymbols.length,
          processedSymbols,
          processedFolder: 'data/processed',
          companies: symbols,
        });
      }

      if (req.method === 'POST' && route === '/api/admin/data/rescan') {
        if (!requireUser(req, res, 'admin')) return;
        const processedSymbols = getProcessedSymbols();
        return json(res, 200, {
          message: `${processedSymbols.length} processed CSV files are ready.`,
          processedSymbols,
        });
      }

      if (req.method === 'POST' && route === '/api/admin/data') {
        if (!requireUser(req, res, 'admin')) return;
        const body = await parseBody(req, 15_000_000);
        const symbol = String(body.symbol || '').toUpperCase();
        if (!validSymbol(symbol)) return json(res, 400, { error: 'Enter a valid company symbol.' });
        const error = validateCsv(body.csv);
        if (error) return json(res, 400, { error });
        writeFileSync(join(processedDataRoot, `${symbol}.csv`), body.csv, 'utf8');
        return json(res, 201, { message: `${symbol}.csv was saved directly to data/processed.` });
      }

      if (route.startsWith('/api/')) return json(res, 404, { error: 'API route not found.' });

      const relative = route === '/'
        ? 'index.html'
        : normalize(route).replace(/^(\.\.[/\\])+/, '').replace(/^[/\\]/, '');
      const path = resolve(frontendDir, relative);
      const frontendRoot = resolve(frontendDir);
      const pathIsSafe = path === frontendRoot || path.startsWith(`${frontendRoot}\\`) || path.startsWith(`${frontendRoot}/`);
      const safePath = pathIsSafe && existsSync(path) ? path : join(frontendDir, 'index.html');
      const content = readFileSync(safePath);

      res.writeHead(200, {
        'content-type': mime(safePath),
        'content-length': content.length,
        'cache-control': extname(safePath) === '.html' ? 'no-cache' : 'public, max-age=3600',
        'content-security-policy': "default-src 'self'; style-src 'self'; script-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'",
      });
      res.end(content);
    } catch (error) {
      console.error(error);
      return json(res, 500, { error: error.message || 'Unexpected server error.' });
    }
  };

  const server = http.createServer(handler);
  server.on('close', () => db.close());
  return { server, db, rootDir };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { server } = createApp();
  const port = Number(process.env.PORT || 8080);
  const host = process.env.HOST || '0.0.0.0';
  server.listen(port, host, () => {
    console.log(`NEPSE Predictor running at http://${host}:${port}`);
  });
}
