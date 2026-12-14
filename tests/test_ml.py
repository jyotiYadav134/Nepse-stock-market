import math
import unittest
from pathlib import Path

from ml.lstm_numpy import NumpyLSTM
from ml.market import analyze_market, history_from_closes, metric_set


ROOT = Path(__file__).resolve().parents[1]


class ModelIntegrationTests(unittest.TestCase):
    def test_actual_adbl_lstm_artifact_runs(self):
        model = NumpyLSTM(
            ROOT / "models/lstm/ADBL/LSTM_model.keras",
            ROOT / "models/scalers/ADBL/lstm_scaler.pkl",
        )
        closes = [420 + index * 0.25 + math.sin(index / 7) * 6 for index in range(120)]
        forecast = model.forecast(closes, 3)
        self.assertEqual(len(forecast), 3)
        self.assertTrue(all(math.isfinite(value) and value > 0 for value in forecast))

    def test_market_regimes_and_metrics(self):
        closes = [400 + index * 0.4 + math.sin(index / 5) * 9 for index in range(150)]
        market = analyze_market(history_from_closes(closes))
        self.assertIn(market["state"], {"bullish", "bearish", "sideways"})
        self.assertGreater(len(market["points"]), 100)
        metrics = metric_set([1, 2, 3, 4], [1.1, 1.9, 3.2, 3.8])
        self.assertIsNotNone(metrics["rmse"])


if __name__ == "__main__":
    unittest.main()
