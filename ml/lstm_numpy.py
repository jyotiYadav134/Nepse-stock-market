from __future__ import annotations

import zipfile
from pathlib import Path

import h5py
import joblib
import numpy as np


def _sigmoid(value):
    value = np.clip(value, -60, 60)
    return 1.0 / (1.0 + np.exp(-value))


def _run_layer(sequence, kernel, recurrent, bias, return_sequences):
    units = recurrent.shape[0]
    hidden = np.zeros(units, dtype=np.float64)
    cell = np.zeros(units, dtype=np.float64)
    outputs = []
    for value in sequence:
        x = np.asarray(value, dtype=np.float64).reshape(-1)
        z = x @ kernel + hidden @ recurrent + bias
        input_gate = _sigmoid(z[:units])
        forget_gate = _sigmoid(z[units:2 * units])
        candidate = np.tanh(z[2 * units:3 * units])
        output_gate = _sigmoid(z[3 * units:])
        cell = forget_gate * cell + input_gate * candidate
        hidden = output_gate * np.tanh(cell)
        outputs.append(hidden.copy())
    return np.asarray(outputs) if return_sequences else hidden


class NumpyLSTM:
    def __init__(self, model_path: Path, scaler_path: Path):
        self.model_path = Path(model_path)
        self.scaler = joblib.load(scaler_path)
        with zipfile.ZipFile(self.model_path) as archive:
            weights = archive.read("model.weights.h5")
        import io
        with h5py.File(io.BytesIO(weights), "r") as handle:
            self.k1 = handle["layers/lstm/cell/vars/0"][:]
            self.r1 = handle["layers/lstm/cell/vars/1"][:]
            self.b1 = handle["layers/lstm/cell/vars/2"][:]
            self.k2 = handle["layers/lstm_1/cell/vars/0"][:]
            self.r2 = handle["layers/lstm_1/cell/vars/1"][:]
            self.b2 = handle["layers/lstm_1/cell/vars/2"][:]
            self.dense_kernel = handle["layers/dense/vars/0"][:]
            self.dense_bias = handle["layers/dense/vars/1"][:]
        self.lookback = 60

    def predict_scaled(self, scaled_sequence):
        first = _run_layer(np.asarray(scaled_sequence).reshape(-1, 1), self.k1, self.r1, self.b1, True)
        second = _run_layer(first, self.k2, self.r2, self.b2, False)
        return float((second @ self.dense_kernel + self.dense_bias).reshape(-1)[0])

    def forecast(self, closes, horizon=1):
        values = np.asarray(closes, dtype=float).reshape(-1)
        if len(values) < self.lookback:
            raise ValueError(f"LSTM requires at least {self.lookback} closing prices.")
        scaled = self.scaler.transform(values.reshape(-1, 1)).reshape(-1).tolist()
        predictions = []
        for _ in range(horizon):
            next_scaled = self.predict_scaled(scaled[-self.lookback:])
            next_price = float(self.scaler.inverse_transform([[next_scaled]])[0, 0])
            predictions.append(next_price)
            scaled.append(next_scaled)
        return predictions

    def backtest(self, closes, samples=30):
        values = np.asarray(closes, dtype=float).reshape(-1)
        start = max(self.lookback, len(values) - samples)
        actual, predicted = [], []
        scaled = self.scaler.transform(values.reshape(-1, 1)).reshape(-1)
        for index in range(start, len(values)):
            guess = self.predict_scaled(scaled[index - self.lookback:index])
            predicted.append(float(self.scaler.inverse_transform([[guess]])[0, 0]))
            actual.append(float(values[index]))
        return actual, predicted
