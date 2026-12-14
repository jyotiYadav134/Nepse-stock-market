from __future__ import annotations

import csv
import math
from datetime import datetime, timedelta, timezone
from pathlib import Path

import numpy as np


def _number(value):
    try:
        cleaned = str(value).replace(",", "").strip()
        return float(cleaned) if cleaned else None
    except (TypeError, ValueError):
        return None


def load_csv_history(path: Path):
    if not path.exists():
        return None
    rows = []
    with path.open("r", encoding="utf-8-sig", newline="") as stream:
        reader = csv.DictReader(stream)
        for raw in reader:
            row = {str(k).strip().lower(): v for k, v in raw.items() if k is not None}
            close = _number(row.get("close", row.get("ltp")))
            if close is None or close <= 0:
                continue
            rows.append({
                "date": row.get("date") or row.get("businessdate") or row.get("time") or "",
                "close": close,
                "open": _number(row.get("open")) or close,
                "high": _number(row.get("high")) or close,
                "low": _number(row.get("low")) or close,
                "volume": _number(row.get("volume", row.get("totaltradedquantity"))) or 0.0,
            })
    if not rows:
        return None
    return rows


def history_from_closes(values):
    closes = np.asarray(values, dtype=float).reshape(-1)
    closes = closes[np.isfinite(closes) & (closes > 0)]
    start = datetime.now(timezone.utc).date() - timedelta(days=max(len(closes) - 1, 0))
    return [{
        "date": (start + timedelta(days=index)).isoformat(),
        "close": float(close),
        "open": float(close),
        "high": float(close),
        "low": float(close),
        "volume": 0.0,
    } for index, close in enumerate(closes)]


def _sma(values, window):
    result = np.full(len(values), np.nan)
    if len(values) >= window:
        result[window - 1:] = np.convolve(values, np.ones(window) / window, mode="valid")
    return result


def _rsi(values, window=14):
    changes = np.diff(values, prepend=values[0])
    gains = np.maximum(changes, 0)
    losses = np.maximum(-changes, 0)
    avg_gain = _sma(gains, window)
    avg_loss = _sma(losses, window)
    with np.errstate(divide="ignore", invalid="ignore"):
        rs = avg_gain / avg_loss
        result = 100 - (100 / (1 + rs))
    result[(avg_loss == 0) & (avg_gain > 0)] = 100
    result[(avg_loss == 0) & (avg_gain == 0)] = 50
    return result


def _kmeans(features, k=3, iterations=80):
    if len(features) < k:
        return np.zeros(len(features), dtype=int), np.zeros((k, features.shape[1]))
    normalized = (features - features.mean(axis=0)) / np.where(features.std(axis=0) < 1e-9, 1, features.std(axis=0))
    order = np.argsort(normalized[:, 0])
    seeds = [order[int((len(order) - 1) * p)] for p in np.linspace(0.15, 0.85, k)]
    centers = normalized[seeds].copy()
    labels = np.zeros(len(normalized), dtype=int)
    for _ in range(iterations):
        distances = ((normalized[:, None, :] - centers[None, :, :]) ** 2).sum(axis=2)
        new_labels = distances.argmin(axis=1)
        if np.array_equal(labels, new_labels):
            break
        labels = new_labels
        for cluster in range(k):
            members = normalized[labels == cluster]
            if len(members):
                centers[cluster] = members.mean(axis=0)
    return labels, centers


def analyze_market(rows):
    if not rows or len(rows) < 25:
        return {"state": "insufficient data", "confidence": 0, "points": [], "indicators": {}}
    closes = np.asarray([row["close"] for row in rows], dtype=float)
    highs = np.asarray([row.get("high", row["close"]) for row in rows], dtype=float)
    lows = np.asarray([row.get("low", row["close"]) for row in rows], dtype=float)
    returns = np.diff(closes, prepend=closes[0]) / np.where(np.roll(closes, 1) == 0, 1, np.roll(closes, 1))
    returns[0] = 0
    sma5 = _sma(closes, 5)
    sma20 = _sma(closes, 20)
    volatility = np.array([np.std(returns[max(0, i - 9):i + 1]) for i in range(len(returns))])
    rsi = _rsi(closes)
    spread = (highs - lows) / np.where(closes == 0, 1, closes)
    ratio = closes / sma20 - 1
    matrix = np.column_stack([returns, ratio, volatility, (rsi - 50) / 50, spread])
    valid = np.isfinite(matrix).all(axis=1)
    valid_indices = np.where(valid)[0]
    features = matrix[valid]
    labels, _ = _kmeans(features, 3)
    return_means = [features[labels == c, 0].mean() if np.any(labels == c) else 0 for c in range(3)]
    ordered = np.argsort(return_means)
    names = {int(ordered[0]): "bearish", int(ordered[1]): "sideways", int(ordered[2]): "bullish"}
    current_label = int(labels[-1])
    state = names[current_label]
    cluster_returns = features[labels == current_label, 0]
    separation = abs(float(return_means[current_label])) / (float(np.std(features[:, 0])) + 1e-9)
    confidence = int(max(45, min(92, 55 + separation * 25 + math.log10(max(len(cluster_returns), 1)) * 5)))
    label_by_index = {int(idx): names[int(label)] for idx, label in zip(valid_indices, labels)}
    points = [{
        "date": rows[i].get("date") or str(i + 1),
        "close": round(float(closes[i]), 2),
        "regime": label_by_index.get(i, "unknown"),
    } for i in range(max(0, len(rows) - 220), len(rows))]
    return {
        "state": state,
        "confidence": confidence,
        "points": points,
        "indicators": {
            "sma5": round(float(sma5[-1]), 2),
            "sma20": round(float(sma20[-1]), 2),
            "rsi14": round(float(rsi[-1]), 2),
            "volatility20": round(float(np.std(returns[-20:]) * 100), 2),
            "dailyReturn": round(float(returns[-1] * 100), 2),
        },
    }


def metric_set(actual, predicted):
    actual = np.asarray(actual, dtype=float).reshape(-1)
    predicted = np.asarray(predicted, dtype=float).reshape(-1)
    size = min(len(actual), len(predicted))
    if size < 2:
        return None
    actual, predicted = actual[-size:], predicted[-size:]
    valid = np.isfinite(actual) & np.isfinite(predicted)
    actual, predicted = actual[valid], predicted[valid]
    if len(actual) < 2:
        return None
    errors = predicted - actual
    rmse = float(np.sqrt(np.mean(errors ** 2)))
    mae = float(np.mean(np.abs(errors)))
    nonzero = np.abs(actual) > 1e-9
    mape = float(np.mean(np.abs(errors[nonzero] / actual[nonzero])) * 100) if np.any(nonzero) else None
    denominator = float(np.sum((actual - actual.mean()) ** 2))
    r2 = 1 - float(np.sum(errors ** 2)) / denominator if denominator > 1e-9 else None
    direction_actual = np.sign(np.diff(actual))
    direction_pred = np.sign(np.diff(predicted))
    direction = float(np.mean(direction_actual == direction_pred) * 100) if len(direction_actual) else None
    return {"rmse": round(rmse, 4), "mae": round(mae, 4), "mape": round(mape, 2) if mape is not None else None,
            "r2": round(r2, 4) if r2 is not None else None, "directionAccuracy": round(direction, 2) if direction is not None else None,
            "samples": int(len(actual))}
