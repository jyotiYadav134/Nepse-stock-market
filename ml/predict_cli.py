#!/usr/bin/env python3
from __future__ import annotations

import json
import math
import os
import sys
import warnings
from datetime import datetime, timezone
from pathlib import Path

import joblib
import numpy as np

from lstm_numpy import NumpyLSTM
from market import analyze_market, history_from_closes, load_csv_history, metric_set

warnings.filterwarnings("ignore")

ROOT = Path(__file__).resolve().parents[1]
MODEL_ROOT = Path(os.environ.get("MODEL_ROOT", ROOT / "models"))
DATA_ROOT = Path(os.environ.get("DATA_ROOT", ROOT / "data"))
PROCESSED_DATA_ROOT = DATA_ROOT / "processed"


def _paths(symbol):
    return {
        "lstm": MODEL_ROOT / "lstm" / symbol / "LSTM_model.keras",
        "scaler": MODEL_ROOT / "scalers" / symbol / "lstm_scaler.pkl",
        "arima": MODEL_ROOT / "arima" / symbol / "ARIMA_model.pkl",
        "csv": PROCESSED_DATA_ROOT / f"{symbol}.csv",
    }


def _load_arima(path):
    return joblib.load(path)


def _arima_history(model):
    candidates = [
        getattr(getattr(getattr(model, "arima_res_", None), "model", None), "endog", None),
        getattr(getattr(model, "model", None), "endog", None),
        getattr(getattr(getattr(model, "model", None), "data", None), "endog", None),
        getattr(getattr(model, "data", None), "endog", None),
    ]

    for value in candidates:
        if value is None:
            continue
        array = np.asarray(value, dtype=float).reshape(-1)
        array = array[np.isfinite(array) & (array > 0)]
        if len(array):
            return array

    return None


def _arima_forecast(model, horizon):
    if hasattr(model, "predict"):
        try:
            return np.asarray(
                model.predict(n_periods=horizon),
                dtype=float,
            ).reshape(-1).tolist()
        except TypeError:
            pass

    if hasattr(model, "forecast"):
        try:
            return np.asarray(
                model.forecast(steps=horizon),
                dtype=float,
            ).reshape(-1).tolist()
        except TypeError:
            return np.asarray(
                model.forecast(horizon),
                dtype=float,
            ).reshape(-1).tolist()

    raise ValueError(
        "The saved ARIMA object does not expose a supported forecast method."
    )


def _arima_backtest(model, closes):
    predicted = None

    if hasattr(model, "predict_in_sample"):
        try:
            predicted = np.asarray(
                model.predict_in_sample(),
                dtype=float,
            ).reshape(-1)
        except Exception:
            predicted = None

    if predicted is None and hasattr(model, "fittedvalues"):
        predicted = np.asarray(
            model.fittedvalues,
            dtype=float,
        ).reshape(-1)

    if predicted is None:
        return None

    size = min(len(closes), len(predicted), 120)
    return metric_set(
        np.asarray(closes)[-size:],
        predicted[-size:],
    )


def _get_history(symbol, paths, arima_holder, warnings_list):
    # The CSV is read directly from data/processed. There is no import,
    # copy, or second validation stage in the application.
    if paths["csv"].exists():
        csv_rows = load_csv_history(paths["csv"])
        if csv_rows:
            return csv_rows, f"processed CSV ({paths['csv'].name})"
        warnings_list.append(
            f"{paths['csv'].name} exists but contains no usable closing prices."
        )

    # A saved ARIMA training series remains a fallback when a processed CSV
    # has not yet been supplied for a company.
    if paths["arima"].exists():
        try:
            if arima_holder.get("model") is None:
                arima_holder["model"] = _load_arima(paths["arima"])
            closes = _arima_history(arima_holder["model"])
            if closes is not None:
                return history_from_closes(closes), "saved ARIMA training series"
        except Exception as error:
            warnings_list.append(f"ARIMA history unavailable: {error}")

    return None, None


def analyze(symbol):
    paths = _paths(symbol)
    warnings_list = []
    holder = {"model": None}
    rows, source = _get_history(symbol, paths, holder, warnings_list)

    if not rows:
        raise ValueError(
            f"No historical series is available for {symbol}. "
            f"Add {symbol}.csv to data/processed."
        )

    market = analyze_market(rows)

    return {
        "symbol": symbol,
        "source": source,
        "currentPrice": round(float(rows[-1]["close"]), 2),
        "market": market,
        "history": [
            {
                "date": row["date"],
                "close": round(float(row["close"]), 2),
            }
            for row in rows[-240:]
        ],
        "warnings": warnings_list,
    }


def predict(symbol, horizon):
    paths = _paths(symbol)
    warnings_list = []
    holder = {"model": None}
    rows, source = _get_history(symbol, paths, holder, warnings_list)

    if not rows:
        raise ValueError(
            f"No historical series is available for {symbol}. "
            f"Add {symbol}.csv with at least 61 rows to data/processed."
        )

    closes = np.asarray(
        [row["close"] for row in rows],
        dtype=float,
    )

    forecasts = {}
    metrics = {}

    if paths["arima"].exists():
        try:
            model = holder.get("model") or _load_arima(paths["arima"])
            holder["model"] = model
            forecasts["arima"] = [
                round(float(value), 2)
                for value in _arima_forecast(model, horizon)
            ]
            metrics["arima"] = _arima_backtest(model, closes)
        except Exception as error:
            warnings_list.append(f" ")

    if paths["lstm"].exists() and paths["scaler"].exists():
        try:
            model = NumpyLSTM(paths["lstm"], paths["scaler"])
            forecasts["lstm"] = [
                round(float(value), 2)
                for value in model.forecast(closes, horizon)
            ]
            actual, fitted = model.backtest(closes, 30)
            metrics["lstm"] = metric_set(actual, fitted)
        except Exception as error:
            warnings_list.append(f"LSTM forecast unavailable: {error}")

    if not forecasts:
        raise ValueError(
            "No forecast could be generated. " + " ".join(warnings_list)
        )

    usable = [
        (name, value.get("rmse"))
        for name, value in metrics.items()
        if value
        and value.get("rmse") is not None
        and name in forecasts
    ]

    if usable:
        best = min(usable, key=lambda item: item[1])[0]
    elif "lstm" in forecasts:
        best = "lstm"
    else:
        best = next(iter(forecasts))

    current = float(closes[-1])
    selected = float(forecasts[best][0])
    change = ((selected - current) / current * 100) if current else 0
    market = analyze_market(rows)

    return {
        "symbol": symbol,
        "generatedAt": datetime.now(timezone.utc).isoformat(),
        "source": source,
        "horizon": horizon,
        "currentPrice": round(current, 2),
        "predictions": forecasts,
        "metrics": metrics,
        "bestModel": best.upper(),
        "selectedPrediction": round(selected, 2),
        "predictedChangePercent": round(change, 2),
        "market": market,
        "history": [
            {
                "date": row["date"],
                "close": round(float(row["close"]), 2),
            }
            for row in rows[-240:]
        ],
        "availability": {
            "lstm": paths["lstm"].exists() and paths["scaler"].exists(),
            "arima": paths["arima"].exists(),
            "processedCsv": paths["csv"].exists(),
        },
        "warnings": warnings_list,
        "disclaimer": (
            "Educational forecast based on historical prices. It is not "
            "financial advice and does not account for news, fundamentals, "
            "liquidity, or policy changes."
        ),
    }


def clean(value):
    if isinstance(value, dict):
        return {
            key: clean(item)
            for key, item in value.items()
        }

    if isinstance(value, list):
        return [clean(item) for item in value]

    if isinstance(value, (np.floating, float)):
        return (
            None
            if not math.isfinite(float(value))
            else float(value)
        )

    if isinstance(value, np.integer):
        return int(value)

    return value


def main():
    request = json.load(sys.stdin)
    symbol = str(request.get("symbol", "")).upper()

    if not symbol or not all(
        character.isalnum() or character in ".-"
        for character in symbol
    ):
        raise ValueError("Invalid stock symbol.")

    action = request.get("action")

    if action == "predict":
        result = predict(
            symbol,
            max(1, min(7, int(request.get("horizon", 1)))),
        )
    elif action == "analyze":
        result = analyze(symbol)
    else:
        raise ValueError("Unsupported prediction action.")

    print(json.dumps(clean(result), separators=(",", ":")))


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        print(json.dumps({"error": str(error)}))
        sys.exit(1)
