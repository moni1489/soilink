"""
Проверка выполненной работы без слов подрядчика: датчик и спутник.

  полив      — влажность должна подскочить около времени задачи
  подкормка  — EC должна вырасти (жидкая — за часы; сухая — после дождя/полива,
               поэтому окно сутки)
  защита     — почвенный датчик пестициды не видит: «не проверяется»
  спутник    — на поле больше ~6 га (пиксель MODIS 250 м) в сезон вегетации
               NDVI должен расти; пик < 0.3 — поле похоже на необработанное

Датчик видит одну точку: «подтверждено» значит «около датчика работа была»,
а не «всё поле сделано», и дозу он не меряет — только факт.
"""
from datetime import date, datetime, timedelta, timezone
from statistics import median
from typing import Optional

WINDOW = {"water": (timedelta(hours=4), timedelta(hours=4)),
          "fertilizer": (timedelta(hours=4), timedelta(hours=24))}
BASE_SPAN = timedelta(hours=2)   # фон до события
WATER_RISE = 4.0                 # п.п. объёмной влажности
EC_RISE_REL, EC_RISE_ABS = 0.2, 0.15
MIN_SAT_HA = 6.0
NDVI_BARE = 0.3
SEASON = range(5, 10)            # май–сентябрь


def _jump(series: list[tuple[datetime, float]], start: datetime, end: datetime) -> Optional[tuple[float, float]]:
    """Самый большой устойчивый подъём (фон, после) в окне; два подряд замера выше фона — не выброс."""
    best = None
    for i in range(len(series) - 1):
        ts, _ = series[i]
        if not start <= ts <= end:
            continue
        base = [v for t, v in series if ts - BASE_SPAN <= t < ts]
        if not base:
            continue
        b = median(base)
        after = min(series[i][1], series[i + 1][1])
        if best is None or after - b > best[1] - best[0]:
            best = (b, after)
    return best


def sensor_check(readings: list[tuple[datetime, Optional[float], Optional[float]]], kind: str, at: datetime) -> dict:
    """readings: (время, влажность %, EC мСм/см), по возрастанию времени."""
    if kind not in WINDOW:
        return {"status": "unsupported"}
    before, after = WINDOW[kind]
    idx = 1 if kind == "water" else 2
    series = [(r[0], r[idx]) for r in readings if r[idx] is not None]
    if not any(at - before <= t <= at + after for t, _ in series):
        return {"status": "no_data"}
    j = _jump(series, at - before, at + after)
    if j is None:
        return {"status": "no_data"}
    b, a = j
    ok = (a - b >= WATER_RISE) if kind == "water" else (a - b >= max(EC_RISE_ABS, EC_RISE_REL * b))
    return {"status": "confirmed" if ok else "not_confirmed",
            "metric": "soil_moisture" if kind == "water" else "electrical_conductivity",
            "before": round(b, 2), "after": round(a, 2)}


def satellite_check(field, at: date) -> dict:
    if (field.area_hectares or 0) < MIN_SAT_HA:
        return {"status": "field_too_small"}
    if field.latitude is None or field.longitude is None:
        return {"status": "no_data"}
    from app.services.satellite_service import ndvi_series
    in_season = at.month in SEASON
    # Вне сезона смотрим прошлый сезон — для справки
    year = at.year if at.month >= SEASON.start else at.year - 1
    end = at if in_season else date(year, SEASON.stop - 1, 30)
    vals = [v for v in ndvi_series(field.latitude, field.longitude, date(year, SEASON.start, 1), end).values()
            if v is not None]
    if not vals:
        return {"status": "no_data"}
    peak = round(max(vals), 2)
    if not in_season:
        return {"status": "off_season", "ndvi_peak": peak, "season": year}
    return {"status": "vegetation" if peak >= NDVI_BARE else "no_vegetation", "ndvi_peak": peak, "season": year}


def check(db, field, kind: str, at: datetime) -> dict:
    from app.models.reading import SensorReading
    if at.tzinfo is None:
        at = at.replace(tzinfo=timezone.utc)
    before, after = WINDOW.get(kind, (timedelta(0), timedelta(0)))
    rows = (db.query(SensorReading.sensor_id, SensorReading.timestamp,
                     SensorReading.soil_moisture, SensorReading.electrical_conductivity)
            .filter(SensorReading.field_id == field.id,
                    SensorReading.timestamp >= at - before - BASE_SPAN,
                    SensorReading.timestamp <= at + after + timedelta(hours=1))
            .order_by(SensorReading.timestamp).all())
    by_sensor: dict[str, list] = {}
    for sid, ts, m, ec in rows:
        by_sensor.setdefault(sid, []).append((ts if ts.tzinfo else ts.replace(tzinfo=timezone.utc), m, ec))
    # Достаточно одного датчика поля, который увидел работу
    results = [dict(sensor_check(r, kind, at), sensor_id=sid) for sid, r in sorted(by_sensor.items())]
    rank = {"confirmed": 0, "not_confirmed": 1, "no_data": 2, "unsupported": 3}
    sensor = min(results, key=lambda r: rank[r["status"]]) if results else (
        {"status": "unsupported"} if kind not in WINDOW else {"status": "no_sensor"})
    return {"kind": kind, "at": at.isoformat(), "sensor": sensor, "satellite": satellite_check(field, at.date())}


if __name__ == "__main__":
    t0 = datetime(2026, 12, 1, 9, tzinfo=timezone.utc)
    step = timedelta(minutes=30)
    dry = [(t0 + step * i, 22.0 + (i % 2) * 0.4, 0.9) for i in range(-10, 10)]
    wet = [(t, m + (14 if t >= t0 else 0), ec * (1.5 if t >= t0 else 1)) for t, m, ec in dry]
    spike = [(t, m + (9 if t == t0 else 0), ec) for t, m, ec in dry]
    assert sensor_check(wet, "water", t0)["status"] == "confirmed"
    assert sensor_check(dry, "water", t0)["status"] == "not_confirmed"
    assert sensor_check(spike, "water", t0)["status"] == "not_confirmed"     # одиночный выброс
    assert sensor_check(wet, "fertilizer", t0)["status"] == "confirmed"
    assert sensor_check(dry, "fertilizer", t0)["status"] == "not_confirmed"
    assert sensor_check(wet, "water", t0 + timedelta(days=2))["status"] == "no_data"
    assert sensor_check(wet, "protection", t0)["status"] == "unsupported"

    class F:
        area_hectares, latitude, longitude = 0.01, 49.97, 82.37
    assert satellite_check(F, t0.date())["status"] == "field_too_small"

    # Демо-датчик: поливы, которые он «сделал», должны подтверждаться, а дни без полива — нет
    from app.services import demo_sensor as ds
    ok = bad = 0
    for d in range(10):
        day0 = datetime(2026, 11, 20, tzinfo=timezone.utc) + timedelta(days=d)
        rs = [(t, v["soil_moisture"], v["electrical_conductivity"])
              for t in (day0 + step * i for i in range(48)) if (v := ds.greenhouse_reading(t))]
        at = day0 + timedelta(hours=4)                          # 09:00 по Усть-Каменогорску
        watered = ds._watering(int(((day0 + ds.LOCAL).timestamp() / 3600) // 24)) is not None
        got = sensor_check(rs, "water", at)["status"]
        ok += got == ("confirmed" if watered else "not_confirmed")
        bad += got != ("confirmed" if watered else "not_confirmed")
    assert ok >= 8, (ok, bad)
    print(f"work_check: ok, демо-поливы распознаны {ok}/10")
