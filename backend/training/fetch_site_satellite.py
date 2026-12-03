"""
Спутниковые признаки для 80 наблюдений Supplement 2 (40 точек × май/сентябрь 2015).

SMAP L4 работает с 31 марта 2015, MODIS NDVI — с 2000 года, поэтому на даты
отбора проб спутник есть. Берётся тот же сервис и та же функция, что и при
инференсе (app.services.satellite_service.features_at) — признаки train и
prod гарантированно считаются одинаково.

Запуск:
    backend/.venv/bin/python backend/training/fetch_site_satellite.py
"""
import sys
from pathlib import Path

import pandas as pd

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))

from app.services.satellite_service import features_at  # noqa: E402

OUT = HERE / "site_satellite.csv"


def main() -> None:
    df = pd.read_csv(HERE / "soil_dataset.csv",
                     usecols=["sample_id", "season", "latitude", "longitude", "sampling_dt"])
    rows = []
    for r in df.itertuples():
        when = pd.Timestamp(r.sampling_dt).date()
        feats = features_at(r.latitude, r.longitude, when)
        rows.append({"sample_id": r.sample_id, "season": r.season, **feats})
        print(r.sample_id, r.season, when, feats)
    out = pd.DataFrame(rows)
    out.to_csv(OUT, index=False)
    print(f"\n{OUT}: {len(out)} строк, пропусков:\n{out.isna().sum()}")


if __name__ == "__main__":
    main()
