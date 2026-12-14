const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const state = { token: localStorage.getItem('nepse_token'), user: null, companies: [], page: 'dashboard', dashboard: null };
const titles = {
  dashboard: ['MARKET OVERVIEW', 'Dashboard'], analysis: ['TECHNICAL INTELLIGENCE', 'Market analysis'],
  predict: ['MODEL FORECAST', 'Price prediction'], history: ['YOUR ACTIVITY', 'Prediction history'], admin: ['SYSTEM CONTROL', 'Administration'],
};
const UI_VERSION = 'symbols-only-2026-09-01';

const escapeHtml = (value) => String(value ?? '').replace(/[&<>'"]/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' })[char]);
const money = (value) => value == null ? '—' : `NPR ${Number(value).toLocaleString('en-NP', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const number = (value, digits = 2) => value == null ? '—' : Number(value).toLocaleString('en-NP', { maximumFractionDigits: digits });
const when = (value) => value ? new Date(`${value.replace(' ', 'T')}Z`).toLocaleString() : '—';
const regimeBadge = (value) => `<span class="badge ${escapeHtml(String(value || 'unknown').replaceAll(' ', '-'))}">${escapeHtml(value || 'unknown')}</span>`;

function toast(message, type = '') {
  const element = $('#toast'); element.textContent = message; element.className = `toast show ${type}`;
  clearTimeout(toast.timer); toast.timer = setTimeout(() => { element.className = 'toast'; }, 3500);
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    headers: { 'content-type': 'application/json', ...(state.token ? { authorization: `Bearer ${state.token}` } : {}), ...(options.headers || {}) },
  });
  let data = {}; try { data = await response.json(); } catch { /* ignored */ }
  if (response.status === 401 && state.user) logout();
  if (!response.ok) throw new Error(data.error || 'The request could not be completed.');
  return data;
}

function setBusy(button, busy, label) {
  button.disabled = busy;
  button.innerHTML = busy ? '<span class="spinner"></span> Working…' : label;
}

function showAuth() { $('#auth-view').classList.remove('hidden'); $('#app-view').classList.add('hidden'); }
function showApp() {
  $('#auth-view').classList.add('hidden'); $('#app-view').classList.remove('hidden');
  $('#profile-name').textContent = state.user.name; $('#profile-role').textContent = state.user.role === 'admin' ? 'Administrator' : 'Investor';
  $('#avatar').textContent = state.user.name.slice(0, 1).toUpperCase(); $('#admin-nav').classList.toggle('hidden', state.user.role !== 'admin');
}

function logout() { localStorage.removeItem('nepse_token'); state.token = null; state.user = null; showAuth(); }

let registerMode = false;
function toggleAuthMode() {
  registerMode = !registerMode;
  $('#name-field').classList.toggle('hidden', !registerMode);
  $('#auth-title').textContent = registerMode ? 'Create your account' : 'Sign in to your account';
  $('#auth-subtitle').textContent = registerMode ? 'Start analyzing supported NEPSE companies.' : 'Access company analysis and saved forecasts.';
  $('#auth-submit-text').textContent = registerMode ? 'Create account' : 'Sign in';
  $('#auth-switch-copy').textContent = registerMode ? 'Already have an account?' : 'New to NEPSE Insight?';
  $('#auth-switch').textContent = registerMode ? 'Sign in instead' : 'Create an account';
  $('#password').autocomplete = registerMode ? 'new-password' : 'current-password';
}

async function handleAuth(event) {
  event.preventDefault(); const button = $('#auth-form button[type=submit]'); setBusy(button, true, '');
  try {
    const payload = { email: $('#email').value, password: $('#password').value, ...(registerMode ? { name: $('#name').value } : {}) };
    const result = await api(registerMode ? '/api/auth/register' : '/api/auth/login', { method: 'POST', body: JSON.stringify(payload) });
    state.token = result.token; state.user = result.user; localStorage.setItem('nepse_token', state.token); await bootstrap();
  } catch (error) { toast(error.message, 'error'); }
  finally { setBusy(button, false, `<span>${registerMode ? 'Create account' : 'Sign in'}</span><span>→</span>`); }
}

async function bootstrap() {
  if (!state.user) { const result = await api('/api/me'); state.user = result.user; }
  showApp();
  const companyResult = await api('/api/companies'); state.companies = companyResult.companies;
  $('#coverage-label').textContent = `${companyResult.total} companies ready`;
  await navigate('dashboard');
}

function companySymbol(item) {
  return String(item?.symbol ?? item ?? '')
    .replace(/\s*·\s*(?:LSTM|ARIMA)(?:\s*\+\s*(?:LSTM|ARIMA))?\s*$/i, '')
    .trim();
}

function options(selected = '') {
  const selectedSymbol = companySymbol(selected);
  return `<option value="">Select company</option>${state.companies.map((item) => {
    const symbol = companySymbol(item);
    return `<option value="${escapeHtml(symbol)}" ${selectedSymbol === symbol ? 'selected' : ''}>${escapeHtml(symbol)}</option>`;
  }).join('')}`;
}

function lineChart(points, prediction = null) {
  if (!points?.length) return '<div class="empty"><strong>No chart data</strong>Import historical CSV data to draw the series.</div>';
  const data = points.slice(-180); const values = data.map((item) => Number(item.close));
  if (prediction != null) values.push(Number(prediction));
  const width = 900, height = 260, padX = 42, padY = 22; const min = Math.min(...values), max = Math.max(...values); const range = max - min || 1;
  const coords = values.map((value, index) => [padX + index * (width - padX * 2) / Math.max(values.length - 1, 1), height - padY - (value - min) / range * (height - padY * 2)]);
  const historicalCount = data.length; const historyPath = coords.slice(0, historicalCount).map((point, index) => `${index ? 'L' : 'M'}${point[0].toFixed(1)},${point[1].toFixed(1)}`).join(' ');
  const areaPath = `${historyPath} L${coords[historicalCount - 1][0]},${height - padY} L${coords[0][0]},${height - padY} Z`;
  const predictionLine = prediction == null ? '' : `<path d="M${coords[historicalCount - 1].join(',')} L${coords[historicalCount].join(',')}" fill="none" stroke="#d08928" stroke-width="2.5" stroke-dasharray="6 5"/><circle cx="${coords[historicalCount][0]}" cy="${coords[historicalCount][1]}" r="5" fill="#d08928"/>`;
  return `<svg viewBox="0 0 ${width} ${height}" role="img" aria-label="Historical closing-price chart"><defs><linearGradient id="areaFill" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#24966f" stop-opacity=".22"/><stop offset="1" stop-color="#24966f" stop-opacity="0"/></linearGradient></defs>${[0, .25, .5, .75, 1].map((step) => `<line class="chart-grid" x1="${padX}" y1="${padY + step * (height - padY * 2)}" x2="${width - padX}" y2="${padY + step * (height - padY * 2)}"/>`).join('')}<path class="chart-area" d="${areaPath}"/><path class="chart-line" d="${historyPath}"/>${predictionLine}<text class="chart-label" x="4" y="${padY + 4}">${number(max)}</text><text class="chart-label" x="4" y="${height - padY + 4}">${number(min)}</text></svg>`;
}

function regimeChart(points) {
  if (!points?.length) return '<div class="empty">No market-regime points are available.</div>';
  const data = points.slice(-160), values = data.map((x) => Number(x.close)), width = 900, height = 250, pad = 25, min = Math.min(...values), max = Math.max(...values), range = max - min || 1;
  const colors = { bullish: '#24966f', bearish: '#c85d5d', sideways: '#c18a34', unknown: '#a4afab' };
  return `<svg viewBox="0 0 ${width} ${height}" aria-label="K-Means market regimes">${data.map((item, index) => { const x = pad + index * (width - pad * 2) / Math.max(data.length - 1, 1); const y = height - pad - (item.close - min) / range * (height - pad * 2); return `<circle cx="${x}" cy="${y}" r="3.4" fill="${colors[item.regime] || colors.unknown}"/>`; }).join('')}</svg>`;
}

function loading() { $('#content').innerHTML = '<div class="card empty"><span class="spinner"></span><strong>Loading market intelligence</strong></div>'; }

async function navigate(page) {
  if (page === 'admin' && state.user.role !== 'admin') page = 'dashboard';
  state.page = page; $$('#nav button').forEach((button) => button.classList.toggle('active', button.dataset.page === page));
  $('#page-kicker').textContent = titles[page][0]; $('#page-title').textContent = page === 'dashboard' ? greeting() : titles[page][1];
  $('.sidebar').classList.remove('open'); loading();
  try {
    if (page === 'dashboard') await renderDashboard();
    if (page === 'analysis') renderAnalysis();
    if (page === 'predict') renderPredict();
    if (page === 'history') await renderHistory();
    if (page === 'admin') await renderAdmin();
    $('#content').focus();
  } catch (error) { $('#content').innerHTML = `<div class="notice error">${escapeHtml(error.message)}</div>`; }
}

function greeting() { const hour = new Date().getHours(); return `${hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening'}, ${state.user.name.split(' ')[0]}`; }

async function renderDashboard() {
  state.dashboard = await api('/api/dashboard'); const data = state.dashboard; const recent = data.recent || [];
  $('#content').innerHTML = `<section class="welcome"><div><h2>Your NEPSE intelligence desk</h2><p class="muted">Explore historical signals and generate model-backed forecasts.</p></div><button class="primary" data-go="predict">New prediction <span>↗</span></button></section>
  <section class="stats"><article class="stat-card"><header>Supported companies <span class="stat-icon">▦</span></header><strong>${data.modelCoverage.companies}</strong><small>Automatically discovered models</small></article><article class="stat-card"><header>LSTM coverage <span class="stat-icon">⌁</span></header><strong>${data.modelCoverage.lstm}</strong><small>Deep sequence models</small></article><article class="stat-card"><header>ARIMA coverage <span class="stat-icon">↗</span></header><strong>${data.modelCoverage.arima}</strong><small>Statistical time-series models</small></article><article class="stat-card"><header>Your predictions <span class="stat-icon">◷</span></header><strong>${data.predictionCount}</strong><small>Saved securely to history</small></article></section>
  <section class="grid-2"><article class="card"><div class="card-head"><div><h3>Recent predictions</h3><p>Your latest generated forecasts</p></div><button class="link-button" data-go="history">View all</button></div>${recent.length ? `<div class="table-wrap"><table class="data-table"><thead><tr><th>Company</th><th>Current</th><th>Forecast</th><th>Model</th><th>Market</th><th>Created</th></tr></thead><tbody>${recent.map((row) => `<tr><td class="symbol">${escapeHtml(row.symbol)}</td><td>${money(row.current_price)}</td><td>${money(row.predicted_price)}</td><td>${escapeHtml(row.best_model || '—')}</td><td>${regimeBadge(row.market_state)}</td><td>${when(row.created_at)}</td></tr>`).join('')}</tbody></table></div>` : '<div class="empty"><strong>No predictions yet</strong>Select a company and generate your first forecast.</div>'}</article></section>`;
  bindGo();
}

function renderAnalysis() {
  $('#content').innerHTML = `<section class="welcome"><div><h2>Historical market patterns</h2><p class="muted">Use K-Means and technical indicators to understand the current regime.</p></div></section><section class="card"><form id="analysis-form" class="form-bar"><label>NEPSE company<select id="analysis-symbol" class="search-select" required>${options()}</select></label><span></span><button class="primary" type="submit">Analyze market</button></form><div id="analysis-result"><div class="empty"><strong>Select a company</strong>The analysis uses uploaded history or the series stored inside its ARIMA model.</div></div></section>`;
  $('#analysis-form').addEventListener('submit', handleAnalysis);
}

async function handleAnalysis(event) {
  event.preventDefault(); const symbol = $('#analysis-symbol').value; if (!symbol) return toast('Select a company first.', 'error');
  const button = $('#analysis-form button'); setBusy(button, true, 'Analyze market');
  try {
    const result = await api('/api/analysis', { method: 'POST', body: JSON.stringify({ symbol }) }); const i = result.market.indicators;
    $('#analysis-result').innerHTML = `<div class="result-banner"><div class="main-prediction"><small>CURRENT CLOSE</small><strong>${money(result.currentPrice)}</strong></div><div><small>MARKET REGIME</small><strong>${regimeBadge(result.market.state)}</strong></div><div><small>REGIME CONFIDENCE</small><strong>${result.market.confidence}%</strong></div><div><small>DATA SOURCE</small><strong>${escapeHtml(result.source)}</strong></div></div><div class="indicator-grid"><div class="indicator"><small>SMA 5</small><b>${money(i.sma5)}</b></div><div class="indicator"><small>SMA 20</small><b>${money(i.sma20)}</b></div><div class="indicator"><small>RSI 14</small><b>${number(i.rsi14)}</b></div><div class="indicator"><small>20-day volatility</small><b>${number(i.volatility20)}%</b></div><div class="indicator"><small>Daily return</small><b class="${i.dailyReturn >= 0 ? 'positive' : 'negative'}">${number(i.dailyReturn)}%</b></div></div><div class="card-head"><div><h3>K-Means regime map</h3><p><span class="positive">● Bullish</span> · <span class="negative">● Bearish</span> · <span style="color:#b87920">● Sideways</span></p></div></div><div class="chart">${regimeChart(result.market.points)}</div>${warnings(result.warnings)}`;
  } catch (error) { toast(error.message, 'error'); }
  finally { setBusy(button, false, 'Analyze market'); }
}

function renderPredict() {
  $('#content').innerHTML = `<section class="welcome"><div><h2>Company price forecast</h2><p class="muted">Generate a one-to-seven trading-day forecast using your trained models.</p></div></section><section class="card"><form id="predict-form" class="form-bar"><label>NEPSE company<select id="predict-symbol" class="search-select" required>${options()}</select></label><label>Forecast horizon<select id="horizon" class="search-select"><option value="1">1 trading day</option><option value="3">3 trading days</option><option value="5">5 trading days</option><option value="7">7 trading days</option></select></label><button class="primary" type="submit">Generate prediction</button></form></section><div id="prediction-result" class="empty"><strong>Ready when you are</strong>Select a company to compare its available models.</div>`;
  $('#predict-form').addEventListener('submit', handlePredict);
}

function metricCards(value) {
  if (!value) return '<div class="empty">Evaluation metrics are unavailable for this model.</div>';
  return `<div class="metric-grid"><div class="metric"><small>RMSE</small><b>${number(value.rmse, 4)}</b></div><div class="metric"><small>MAE</small><b>${number(value.mae, 4)}</b></div><div class="metric"><small>MAPE</small><b>${number(value.mape)}%</b></div><div class="metric"><small>R²</small><b>${number(value.r2, 4)}</b></div><div class="metric"><small>Direction</small><b>${number(value.directionAccuracy)}%</b></div></div>`;
}

function warnings(items) { return items?.length ? `<div class="notice">${items.map(escapeHtml).join('<br>')}</div>` : ''; }

async function handlePredict(event) {
  event.preventDefault(); const symbol = $('#predict-symbol').value; const horizon = Number($('#horizon').value); if (!symbol) return toast('Select a company first.', 'error');
  const button = $('#predict-form button'); setBusy(button, true, 'Generate prediction'); $('#prediction-result').innerHTML = '<div class="card empty"><span class="spinner"></span><strong>Running trained models</strong>This can take a few seconds.</div>';
  try {
    const result = await api('/api/predictions', { method: 'POST', body: JSON.stringify({ symbol, horizon }) }); const changeClass = result.predictedChangePercent >= 0 ? 'positive' : 'negative';
    const rows = Object.entries(result.predictions).map(([model, values]) => `<tr><td><b>${model.toUpperCase()}</b>${model.toUpperCase() === result.bestModel ? ' <span class="badge bullish">Selected</span>' : ''}</td><td>${money(values[0])}</td><td class="${values[0] >= result.currentPrice ? 'positive' : 'negative'}">${number((values[0] - result.currentPrice) / result.currentPrice * 100)}%</td><td>${values.map(money).join(' · ')}</td></tr>`).join('');
    $('#prediction-result').innerHTML = `<section class="result-banner"><div class="main-prediction"><small>SELECTED NEXT CLOSE</small><strong>${money(result.selectedPrediction)}</strong><span class="${changeClass}">${result.predictedChangePercent >= 0 ? '▲' : '▼'} ${number(Math.abs(result.predictedChangePercent))}%</span></div><div><small>CURRENT CLOSE</small><strong>${money(result.currentPrice)}</strong></div><div><small>BEST MODEL</small><strong>${escapeHtml(result.bestModel)}</strong></div><div><small>MARKET REGIME</small><strong>${regimeBadge(result.market.state)}</strong></div></section><section class="grid-2"><article class="card"><div class="card-head"><div><h3>Historical close and selected forecast</h3><p>${escapeHtml(result.symbol)} · ${escapeHtml(result.source)}</p></div></div><div class="chart">${lineChart(result.history, result.selectedPrediction)}</div></article><article class="card"><div class="card-head"><div><h3>Model comparison</h3><p>Lower error is better</p></div></div><div class="table-wrap"><table class="data-table"><thead><tr><th>Model</th><th>Next close</th><th>Change</th><th>${horizon}-day path</th></tr></thead><tbody>${rows}</tbody></table></div></article></section><section class="card" style="margin-top:1rem"><div class="card-head"><div><h3>Evaluation metrics</h3><p>Calculated on recent historical samples when available</p></div></div>${Object.entries(result.predictions).map(([model]) => `<h3 style="margin:1rem 0 .6rem">${model.toUpperCase()}</h3>${metricCards(result.metrics[model])}`).join('')}${warnings(result.warnings)}<div class="notice">${escapeHtml(result.disclaimer)}</div></section>`;
    toast(`${symbol} prediction saved to your history.`);
  } catch (error) { $('#prediction-result').innerHTML = `<div class="notice error">${escapeHtml(error.message)}</div>`; }
  finally { setBusy(button, false, 'Generate prediction'); }
}

async function renderHistory() {
  const result = await api('/api/predictions/history'); const rows = result.predictions;
  $('#content').innerHTML = `<section class="welcome"><div><h2>Prediction history</h2><p class="muted">An audit trail of the forecasts generated from your account.</p></div><button class="primary" data-go="predict">New prediction</button></section><section class="card">${rows.length ? `<div class="table-wrap"><table class="data-table"><thead><tr><th>ID</th><th>Company</th><th>Current close</th><th>Predicted close</th><th>Change</th><th>Best model</th><th>Regime</th><th>Generated</th></tr></thead><tbody>${rows.map((row) => { const change = row.current_price ? (row.predicted_price - row.current_price) / row.current_price * 100 : null; return `<tr><td>#${row.id}</td><td class="symbol">${escapeHtml(row.symbol)}</td><td>${money(row.current_price)}</td><td>${money(row.predicted_price)}</td><td class="${change >= 0 ? 'positive' : 'negative'}">${change == null ? '—' : `${number(change)}%`}</td><td>${escapeHtml(row.best_model || '—')}</td><td>${regimeBadge(row.market_state)}</td><td>${when(row.created_at)}</td></tr>`; }).join('')}</tbody></table></div>` : '<div class="empty"><strong>Your history is empty</strong>Completed predictions will appear here.</div>'}</section>`; bindGo();
}

async function renderAdmin() {
  const data = await api('/api/admin/status');
  const processedList = data.processedSymbols.length
    ? data.processedSymbols.map((symbol) => `<span class="badge bullish" style="margin:.18rem">${escapeHtml(symbol)}.csv</span>`).join('')
    : '<div class="empty"><strong>No processed CSV files found</strong>Add files such as ADBL.csv to data/processed.</div>';
  $('#content').innerHTML = `<section class="welcome"><div><h2>System administration</h2><p class="muted">Processed CSV files are detected and used automatically without an import step.</p></div><button id="rescan-processed" class="secondary">Refresh processed folder</button></section><section class="admin-grid"><article class="stat-card"><header>Registered users <span class="stat-icon">◎</span></header><strong>${data.users}</strong><small>Authorized accounts</small></article><article class="stat-card"><header>Generated predictions <span class="stat-icon">↗</span></header><strong>${data.predictions}</strong><small>System-wide total</small></article><article class="stat-card"><header>Processed datasets <span class="stat-icon">▤</span></header><strong>${data.importedDatasets}</strong><small>Read directly from data/processed</small></article></section><section class="grid-2"><article class="card"><div class="card-head"><div><h3>Model and data registry</h3><p>${data.companies.length} supported company symbols · dots show LSTM / ARIMA / CSV</p></div></div><div class="model-list">${data.companies.map((item) => `<div class="model-item"><b>${escapeHtml(item.symbol)}</b><span class="model-dots" title="LSTM / ARIMA / processed CSV"><span class="${item.lstm ? 'on' : ''}"></span><span class="${item.arima ? 'on' : ''}"></span><span class="${item.data ? 'on' : ''}"></span></span></div>`).join('')}</div></article><article class="card"><div class="card-head"><div><h3>Processed CSV folder</h3><p>${escapeHtml(data.processedFolder)} · files are read automatically</p></div></div><div class="upload-box" style="margin-bottom:1rem"><div style="max-height:180px;overflow:auto">${processedList}</div></div><div class="card-head"><div><h3>Optional browser upload</h3><p>Saves the selected file directly to data/processed</p></div></div><form id="upload-form" class="upload-box"><label>Company symbol<select id="upload-symbol" class="search-select" required>${options()}</select></label><label style="margin-top:1rem">CSV file<input id="csv-file" class="field" type="file" accept=".csv,text/csv" required></label><button type="submit" class="primary full" style="margin-top:1rem">Save to processed folder</button></form><div class="notice">Change the demo administrator password and TOKEN_SECRET before deployment.</div></article></section>`;
  $('#upload-form').addEventListener('submit', handleUpload);
  $('#rescan-processed').addEventListener('click', handleProcessedRescan);
}

async function handleUpload(event) {
  event.preventDefault(); const symbol = $('#upload-symbol').value; const file = $('#csv-file').files[0]; if (!symbol || !file) return toast('Select a symbol and CSV file.', 'error');
  const button = $('#upload-form button'); setBusy(button, true, 'Save to processed folder');
  try { const csv = await file.text(); const result = await api('/api/admin/data', { method: 'POST', body: JSON.stringify({ symbol, csv }) }); toast(result.message); await renderAdmin(); }
  catch (error) { toast(error.message, 'error'); }
  finally { if (document.body.contains(button)) setBusy(button, false, 'Save to processed folder'); }
}

async function handleProcessedRescan() {
  const button = $('#rescan-processed');
  setBusy(button, true, 'Refresh processed folder');
  try {
    const result = await api('/api/admin/data/rescan', { method: 'POST', body: JSON.stringify({}) });
    toast(result.message);
    await renderAdmin();
  } catch (error) {
    toast(error.message, 'error');
  } finally {
    if (document.body.contains(button)) setBusy(button, false, 'Refresh processed folder');
  }
}

function bindGo() { $$('[data-go]').forEach((button) => button.addEventListener('click', () => navigate(button.dataset.go))); }

$('#auth-switch').addEventListener('click', toggleAuthMode); $('#auth-form').addEventListener('submit', handleAuth); $('#logout').addEventListener('click', logout);
$('#menu-button').addEventListener('click', () => $('.sidebar').classList.toggle('open'));
$$('#nav button').forEach((button) => button.addEventListener('click', () => navigate(button.dataset.page)));

(async () => {
  console.info(`NEPSE Predictor UI: ${UI_VERSION}`);
  if (!state.token) return showAuth();
  try { await bootstrap(); } catch { logout(); }
})();
