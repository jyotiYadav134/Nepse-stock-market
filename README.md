# NEPSE Insight - Stock Market Analysis and Prediction System

NEPSE Insight is a complete web application built around the supplied company-wise trained models. It provides authentication, investor and administrator dashboards, automatic model discovery, historical charts, K-Means market-regime analysis, ARIMA/LSTM next-close prediction, model evaluation, best-model selection, CSV data import, and persistent prediction history.

The project includes all supplied model artifacts: 346 Keras LSTM models, 346 matching scalers, and 338 ARIMA models. The application supports the union of those symbols and gracefully handles companies for which only one model is available.

## Architecture

- **Web client:** responsive, framework-free single-page interface with accessible forms and native SVG charts.
- **Application API:** Node.js HTTP service using the built-in SQLite driver, scrypt password hashing, signed expiring sessions, protected user/admin routes, and persistent prediction history.
- **Prediction engine:** Python/NumPy inference for the supplied Keras LSTM files, saved ARIMA inference through pmdarima, recent-sample evaluation metrics, technical indicators, and deterministic K-Means clustering.
- **Storage:** SQLite for accounts and forecasts; CSV files for optional fresh OHLCV history; supplied `.keras`, `.pkl`, and scaler files for trained models.

## Main features

- User registration, secure login, logout, and role-based authorization
- Administrator account and dashboard
- Automatic discovery of every valid LSTM and ARIMA model
- Searchable company selection showing model availability
- One-to-seven trading-day forecasts
- ARIMA and LSTM comparison using RMSE, MAE, MAPE, R², and direction accuracy when available
- Automatic selection of the lower-RMSE available model
- Bullish, bearish, and sideways market regimes using K-Means
- SMA 5, SMA 20, RSI 14, volatility, and daily-return indicators
- Historical and forecast SVG charts with no external browser dependencies
- Per-user prediction audit history
- Admin CSV import for refreshed historical data
- Responsive desktop/mobile UI, Docker support, API validation, rate-limited login, and security headers

## Run locally

### Requirements

- Node.js 22.5 or newer (Node 24 LTS recommended)
- Python 3.10-3.12
- Approximately 1.3 GB free disk space after extraction and dependency installation

### Windows PowerShell

```powershell
python -m venv .venv
.venv\Scripts\Activate.ps1
python -m pip install -r requirements.txt
Copy-Item .env.example .env
node backend/server.mjs
```

### macOS or Linux

```bash
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
cp .env.example .env
node backend/server.mjs
```

Open `http://localhost:8080`.

Development administrator:

- Email: `admin@nepse.local`
- Password: `Admin@123`

Change `ADMIN_PASSWORD` and `TOKEN_SECRET` in `.env` before any real deployment. The administrator is created the first time the database starts; changing the environment value later does not overwrite an existing password.

No `npm install` is needed because the server and interface deliberately use Node/browser built-ins only.

## Run with Docker

```bash
cp .env.example .env
docker compose up --build
```

The application is available at `http://localhost:8080`. The `nepse_data` volume preserves accounts, imported CSV files, and prediction history.

## Historical-data behavior

The engine resolves historical closes in this order:

1. `data/SYMBOL.csv`, when an administrator has imported one.
2. The endogenous training series stored in the company's ARIMA artifact.

An imported CSV must contain at least 61 valid rows and a `close` or `LTP` column. Supported optional names include `date`, `open`, `high`, `low`, and `volume`. CSV data is recommended when you want the forecast to use market observations newer than the model-training date.

LSTM prediction needs at least 60 closing values. If a company has an LSTM model but no valid CSV and no loadable ARIMA series, the interface asks the administrator to import data.

## Model integration notes

- The Keras models use a 60-step, one-feature sequence, two 50-unit LSTM layers, dropout during training, and a single linear output.
- `ml/lstm_numpy.py` runs these saved weights directly with NumPy and h5py, so TensorFlow is not required in production.
- The matching saved MinMaxScaler is used for both input scaling and inverse transformation.
- Saved ARIMA objects require the compatible `pmdarima` and `statsmodels` packages listed in `requirements.txt`.
- The report inconsistently refers to both KNN and K-Means. The functional requirements, diagrams, and market-regime objective specify K-Means; this application therefore implements K-Means clustering and does not invent an absent KNN price model.
- Some folders in the supplied archive are empty. The registry counts a model only when its expected artifact file exists.

## Tests

Run Node API/security tests:

```bash
npm test
```

Run Python model/analysis tests against the actual supplied ADBL LSTM artifact:

```bash
python -m unittest tests/test_ml.py
```

Useful health check:

```bash
curl http://localhost:8080/api/health
```

## Important limitation

Predictions are educational estimates derived from historical prices. They do not include company fundamentals, news, monetary policy, political events, order-book liquidity, or investor sentiment. Do not treat a forecast or market-regime label as financial advice or a guaranteed future price.
