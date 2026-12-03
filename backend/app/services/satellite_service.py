"""
Спутниковые данные по точке поля — NASA GIBS, без авторизации (подход из Furrow).

GIBS публикует цветовые таблицы своих слоёв, поэтому цвет пикселя однозначно
переводится обратно в значение: SMAP — бинами по 0.003 м³/м³, MODIS NDVI —
бинами по 0.01. Это не сырые гранулы, а декодированные картинки, зато без
Earthdata-логина и без новых зависимостей (PNG разбирается через zlib).

Слои:
    smap_surface   SMAP L4 влажность 0–5 см, м³/м³, ежедневно, пиксель ~9 км
    smap_rootzone  SMAP L4 влажность 0–100 см, м³/м³, ежедневно, пиксель ~9 км
    ndvi           MODIS Terra NDVI, 16-дневный композит, пиксель 250 м

SMAP видит 9-километровую клетку, а не поле: абсолют с датчиком сравнивать
нельзя, сравнивается динамика (корреляция) и устойчивое смещение (bias).
"""
import re
import struct
import zlib
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta, timezone
from functools import lru_cache
from statistics import median
from typing import Optional

import httpx

GIBS = "https://gibs.earthdata.nasa.gov"
WMS = f"{GIBS}/wms/epsg4326/best/wms.cgi"

LAYERS = {
    "smap_surface": ("SMAP_L4_Analyzed_Surface_Soil_Moisture", "SMAP_Analyzed_Soil_Moisture"),
    "smap_rootzone": ("SMAP_L4_Analyzed_Root_Zone_Soil_Moisture", "SMAP_Analyzed_Soil_Moisture"),
    "ndvi": ("MODIS_Terra_L3_NDVI_16Day", "MODIS_L3_NDVI"),
}
SMAP_START = date(2015, 3, 31)
NDVI_PERIOD = 16

# Окно вокруг точки: 5×5 пикселей по ~1 км. Один пиксель GIBS отдаёт пустым,
# а медиана по окну заодно гасит края облачной маски NDVI.
_HALF_DEG = 0.025
_PX = 5


# --- PNG и цветовые таблицы ------------------------------------------------
def _paeth(a: int, b: int, c: int) -> int:
    p = a + b - c
    pa, pb, pc = abs(p - a), abs(p - b), abs(p - c)
    return a if pa <= pb and pa <= pc else b if pb <= pc else c


def decode_png(data: bytes) -> list[tuple[int, int, int, int]]:
    """RGBA-пиксели PNG (8 бит, RGB/RGBA/палитра). Хватает для ответов GIBS."""
    pos, idat, plte, trns = 8, b"", b"", b""
    w = h = ct = 0
    while pos < len(data):
        n, kind = struct.unpack(">I4s", data[pos:pos + 8])
        chunk = data[pos + 8:pos + 8 + n]
        pos += 12 + n
        if kind == b"IHDR":
            w, h, bit_depth, ct = struct.unpack(">IIBB", chunk[:10])
            if bit_depth != 8:
                raise ValueError(f"PNG bit depth {bit_depth} не поддерживается")
        elif kind == b"PLTE":
            plte = chunk
        elif kind == b"tRNS":
            trns = chunk
        elif kind == b"IDAT":
            idat += chunk
    bpp = {2: 3, 3: 1, 6: 4}[ct]
    raw = zlib.decompress(idat)
    stride = w * bpp
    prev = bytearray(stride)
    out = []
    for y in range(h):
        f = raw[y * (stride + 1)]
        line = bytearray(raw[y * (stride + 1) + 1:(y + 1) * (stride + 1)])
        for i in range(stride):
            a = line[i - bpp] if i >= bpp else 0
            b, c = prev[i], prev[i - bpp] if i >= bpp else 0
            line[i] = (line[i] + (0, a, b, (a + b) // 2, _paeth(a, b, c))[f]) & 0xFF
        prev = line
        for x in range(w):
            px = line[x * bpp:(x + 1) * bpp]
            if ct == 3:
                i = px[0]
                out.append((*plte[3 * i:3 * i + 3], trns[i] if i < len(trns) else 255))
            elif ct == 2:
                out.append((*px, 255))
            else:
                out.append(tuple(px))
    return out


_ENTRY = re.compile(r'rgb="(\d+),(\d+),(\d+)" transparent="false"[^>]*?\svalue="\[([-\d.]+),([-\d.]+|\+INF)\)"')


def parse_colormap(xml: str) -> dict[tuple[int, int, int], float]:
    """rgb -> середина интервала значений (в физических единицах слоя)."""
    out = {}
    for r, g, b, lo, hi in _ENTRY.findall(xml):
        lo_f = float(lo)
        hi_f = float(hi) if hi != "+INF" else lo_f
        out[(int(r), int(g), int(b))] = round((lo_f + hi_f) / 2, 4)
    return out


@lru_cache(maxsize=None)
def _colormap(name: str) -> dict:
    resp = httpx.get(f"{GIBS}/colormaps/v1.3/{name}.xml", timeout=30)
    resp.raise_for_status()
    cmap = parse_colormap(resp.text)
    if len(cmap) < 50:
        raise RuntimeError(f"Цветовая таблица {name} изменилась")
    return cmap


# --- Значение слоя в точке на дату -----------------------------------------
@lru_cache(maxsize=20000)
def sample(layer: str, day: str, lat: float, lon: float) -> Optional[float]:
    """
    Медиана слоя в окне вокруг точки на дату (YYYY-MM-DD) или None.

    Кешируется навсегда: архивные снимки не меняются. Координаты округляются
    вызывающим кодом, иначе кеш не попадает.
    """
    layer_id, cmap_name = LAYERS[layer]
    try:
        cmap = _colormap(cmap_name)
        resp = httpx.get(WMS, params=dict(
            SERVICE="WMS", REQUEST="GetMap", VERSION="1.1.1", LAYERS=layer_id, STYLES="",
            SRS="EPSG:4326", BBOX=f"{lon - _HALF_DEG},{lat - _HALF_DEG},{lon + _HALF_DEG},{lat + _HALF_DEG}",
            WIDTH=_PX, HEIGHT=_PX, FORMAT="image/png", TIME=day), timeout=30)
        resp.raise_for_status()
        pixels = decode_png(resp.content)
    except Exception:
        return None
    vals = [cmap[p[:3]] for p in pixels if p[3] and p[:3] in cmap]
    # Меньше трети валидных пикселей — облака/снег/край, значению не верим
    return float(median(vals)) if len(vals) * 3 >= len(pixels) else None


def _key(lat: float, lon: float) -> tuple[float, float]:
    return round(lat, 3), round(lon, 3)


def _ndvi_dates(start: date, end: date) -> list[date]:
    """Даты 16-дневных композитов MODIS: от 1 января каждого года с шагом 16."""
    out = []
    for y in range(start.year, end.year + 1):
        d = date(y, 1, 1)
        while d.year == y:
            if start <= d <= end:
                out.append(d)
            d += timedelta(days=NDVI_PERIOD)
    return out


def ndvi_composite_for(day: date) -> date:
    """Композит MODIS, в который попадает дата."""
    start = date(day.year, 1, 1)
    return start + timedelta(days=(day - start).days // NDVI_PERIOD * NDVI_PERIOD)


def smap_series(lat: float, lon: float, days: list[date]) -> dict[str, dict[str, Optional[float]]]:
    lat, lon = _key(lat, lon)
    jobs = [(layer, d.isoformat()) for layer in ("smap_surface", "smap_rootzone")
            for d in days if d >= SMAP_START]
    with ThreadPoolExecutor(8) as ex:
        vals = list(ex.map(lambda j: sample(j[0], j[1], lat, lon), jobs))
    out: dict[str, dict[str, Optional[float]]] = {"smap_surface": {}, "smap_rootzone": {}}
    for (layer, d), v in zip(jobs, vals):
        out[layer][d] = v
    return out


def ndvi_series(lat: float, lon: float, start: date, end: date) -> dict[str, Optional[float]]:
    lat, lon = _key(lat, lon)
    ds = [d.isoformat() for d in _ndvi_dates(start, end)]
    with ThreadPoolExecutor(8) as ex:
        vals = list(ex.map(lambda d: sample("ndvi", d, lat, lon), ds))
    return dict(zip(ds, vals))


def features_at(lat: float, lon: float, when: date) -> dict[str, Optional[float]]:
    """
    Спутниковые признаки на дату — те же, что видели модели при обучении.

    SMAP публикуется с задержкой в несколько дней, поэтому берётся первое
    непустое значение за неделю до даты. NDVI — композит, покрывающий дату,
    и пик сезона (максимум композитов с апреля по дату) как мера продуктивности.
    """
    lat, lon = _key(lat, lon)
    feats: dict[str, Optional[float]] = {}
    back = [when - timedelta(days=i) for i in range(8)]
    for layer, name in (("smap_surface", "smap_sm_surface"), ("smap_rootzone", "smap_sm_rootzone")):
        feats[name] = next((v for d in back if d >= SMAP_START
                            and (v := sample(layer, d.isoformat(), lat, lon)) is not None), None)
    season = ndvi_series(lat, lon, date(when.year, 4, 1), when)
    # Текущий композит может ещё не выйти — берём последний доступный
    current = [v for _, v in sorted(season.items()) if v is not None]
    feats["ndvi"] = current[-1] if current else None
    feats["ndvi_peak"] = max(current) if current else None
    return feats


# --- Сверка датчиков со спутником -----------------------------------------
def _pearson(x: list[float], y: list[float]) -> Optional[float]:
    n = len(x)
    if n < 3:
        return None
    mx, my = sum(x) / n, sum(y) / n
    sxy = sum((a - mx) * (b - my) for a, b in zip(x, y))
    sxx = sum((a - mx) ** 2 for a in x)
    syy = sum((b - my) ** 2 for b in y)
    return round(sxy / (sxx * syy) ** 0.5, 2) if sxx > 0 and syy > 0 else None


# Пороги вердикта. ponytail: подобраны на глаз под 9-км пиксель SMAP;
# уточнить, когда накопятся пары «датчик–спутник» по нескольким полям.
R_GOOD = 0.5
BIAS_OK = 8.0   # объёмных %, разброс внутри 9-км клетки SMAP
MIN_PAIRS = 7


def compare(sensor_daily: dict[str, float], smap_daily: dict[str, Optional[float]]) -> dict:
    """
    Датчик (объёмная влажность, %) против SMAP (м³/м³ -> %) по совпадающим дням.

    r     — согласие по сырому ряду (общий тренд сезона завышает его);
    r_change — по суточным приращениям: строже, тренд не помогает;
    bias  — устойчивое смещение датчика относительно SMAP, медиана разностей.
    """
    pairs = sorted((d, s, smap_daily[d] * 100) for d, s in sensor_daily.items()
                   if smap_daily.get(d) is not None)
    out: dict = {"n": len(pairs), "series": [[d, round(s, 1), round(m, 1)] for d, s, m in pairs]}
    if len(pairs) < MIN_PAIRS:
        out["verdict"] = "insufficient"
        return out
    s = [p[1] for p in pairs]
    m = [p[2] for p in pairs]
    diffs = [a - b for a, b in zip(s, m)]
    # Приращения только между соседними днями, иначе пропуски SMAP рвут ряд
    ds, dm = [], []
    for (d0, s0, m0), (d1, s1, m1) in zip(pairs, pairs[1:]):
        if (date.fromisoformat(d1) - date.fromisoformat(d0)).days <= 3:
            ds.append(s1 - s0)
            dm.append(m1 - m0)
    bias = median(diffs)
    out.update(
        r=_pearson(s, m),
        r_change=_pearson(ds, dm),
        bias=round(bias, 1),
        rmse=round((sum(d * d for d in diffs) / len(diffs)) ** 0.5, 1),
        sensor_mean=round(sum(s) / len(s), 1),
        smap_mean=round(sum(m) / len(m), 1),
    )
    r = out["r"] if out["r"] is not None else 0.0
    if r >= R_GOOD and abs(bias) <= BIAS_OK:
        out["verdict"] = "agree"
    elif r >= R_GOOD:
        # Динамика совпадает, уровень нет: калибровка датчика или локальная
        # особенность поля (низина, полив). Сдвиг — подсказка, а не приговор.
        out["verdict"] = "offset"
        out["suggested_offset"] = round(-bias, 1)
    else:
        out["verdict"] = "diverge"
    return out


def _primary_layer(depth_cm: Optional[int]) -> str:
    """Датчик у поверхности сравнивается с SMAP 0–5 см, глубже — с корневой зоной."""
    return "smap_surface" if depth_cm is not None and depth_cm <= 10 else "smap_rootzone"


def field_report(db, field, days: int = 60) -> dict:
    """
    Спутник по полю + сверка с каждым датчиком поля.

    Датчики усредняются по суткам (UTC) и сравниваются с SMAP за тот же день
    по обоим слоям; основной слой выбирается по глубине установки датчика.
    """
    from app.models.reading import SensorReading
    from app.models.sensor import Sensor

    if field.latitude is None or field.longitude is None:
        return {"available": False, "reason": "no_coordinates"}

    today = date.today()
    start = today - timedelta(days=days)
    smap_days = [start + timedelta(days=i) for i in range(days + 1)]
    smap = smap_series(field.latitude, field.longitude, smap_days)
    ndvi = ndvi_series(field.latitude, field.longitude, today - timedelta(days=365), today)

    readings = (db.query(SensorReading)
                .filter(SensorReading.field_id == field.id,
                        SensorReading.timestamp >= datetime.combine(start, datetime.min.time(), timezone.utc),
                        SensorReading.soil_moisture.isnot(None))
                .all())
    by_sensor: dict[str, dict[str, list[float]]] = {}
    for r in readings:
        by_sensor.setdefault(r.sensor_id, {}).setdefault(
            r.timestamp.date().isoformat(), []).append(r.soil_moisture)
    registry = {s.id: s for s in db.query(Sensor).filter(Sensor.id.in_(list(by_sensor))).all()}

    sensors = []
    for sid, daily in sorted(by_sensor.items()):
        mean_daily = {d: sum(v) / len(v) for d, v in daily.items()}
        s = registry.get(sid)
        depth = s.depth_cm if s else None
        sensors.append({
            "sensor_id": sid,
            "name": s.name if s else sid,
            "depth_cm": depth,
            "primary_layer": _primary_layer(depth),
            "days_with_data": len(mean_daily),
            "comparison": {layer: compare(mean_daily, smap[layer])
                           for layer in ("smap_surface", "smap_rootzone")},
        })

    def series(layer):
        return [[d, round(v * 100, 1) if v is not None else None] for d, v in sorted(smap[layer].items())]

    ndvi_points = [[d, v] for d, v in sorted(ndvi.items()) if v is not None]
    return {
        "available": True,
        "latitude": field.latitude,
        "longitude": field.longitude,
        "days": days,
        "smap_pixel_km": 9,
        "smap_surface": series("smap_surface"),
        "smap_rootzone": series("smap_rootzone"),
        "ndvi": ndvi_points,
        "latest": {
            "smap_surface": next((v for _, v in reversed(series("smap_surface")) if v is not None), None),
            "smap_rootzone": next((v for _, v in reversed(series("smap_rootzone")) if v is not None), None),
            "ndvi": ndvi_points[-1][1] if ndvi_points else None,
            "ndvi_date": ndvi_points[-1][0] if ndvi_points else None,
            "ndvi_peak_12m": max((v for _, v in ndvi_points), default=None),
        },
        "sensors": sensors,
        "sources": {
            "smap": "NASA SMAP L4 (SPL4SMGP) via NASA GIBS, 0.003 m³/m³ bins",
            "ndvi": "MODIS Terra L3 NDVI 16-day via NASA GIBS",
        },
    }


if __name__ == "__main__":
    # Самопроверка без сети: PNG-декодер, цветовая таблица, сверка рядов
    raw = b"".join(b"\x01" + bytes([10, 20, 30, 255, 5, 5, 5, 0]) for _ in range(2))
    def chunk(t, d):
        return struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d))
    png = (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", 2, 2, 8, 6, 0, 0, 0))
           + chunk(b"IDAT", zlib.compress(raw)) + chunk(b"IEND", b""))
    px = decode_png(png)
    assert px[0] == (10, 20, 30, 255) and px[1] == (15, 25, 35, 255), px  # Sub-фильтр

    xml = ('<ColorMapEntry rgb="1,2,3" transparent="false" sourceValue="[0.000,0.003)" value="[0.000,0.003)"/>'
           '<ColorMapEntry rgb="0,0,0" transparent="true" sourceValue="[-9999]" value="[-9999]"/>')
    assert parse_colormap(xml) == {(1, 2, 3): 0.0015}

    smap = {f"2026-06-{d:02d}": (20 + d % 5) / 100 for d in range(1, 21)}
    sensor = {k: v * 100 + 10 for k, v in smap.items()}
    res = compare(sensor, smap)
    assert res["verdict"] == "offset" and res["suggested_offset"] == -10.0 and res["r"] == 1.0, res
    assert compare({"2026-06-01": 20}, smap)["verdict"] == "insufficient"
    assert ndvi_composite_for(date(2015, 5, 30)) == date(2015, 5, 25)
    print("satellite_service: ok")
