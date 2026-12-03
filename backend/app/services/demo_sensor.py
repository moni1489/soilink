"""
Демо-режим датчика SL-0001: пока с хаба не пришло ни одного настоящего пакета
(DevEUI может быть уже вписан), бэкенд пишет показания так, будто датчик стоит
в теплице НИШ в горшке с томатами. «Установлен» 15 дней назад.

Модель детерминирована (одно и то же время — одно и то же значение), но
неидеальна, как живой датчик:
  влажность   — поливают не каждый день и в разное время (7–11 ч), по-разному
                щедро; между поливами горшок подсыхает, в жару быстрее
  температура — суточный ход; пасмурные дни прохладнее и ровнее солнечных
  pH          — медленно гуляет около 6.4–6.6, после подкормки проседает
  EC          — подкормка примерно раз в неделю, при подсыхании растёт
  связь       — ~4 % пакетов теряется, изредка хаб молчит 1–1.5 часа,
                изредка датчик выдаёт выброс

С первым настоящим пакетом демо прекращается, а его показания удаляются,
чтобы не смешиваться с настоящими.
"""
import logging
import math
import random
import threading
import time
from datetime import datetime, timedelta, timezone
from typing import Optional

from sqlalchemy import or_

from app.core.db import SessionLocal
from app.models.reading import SensorReading
from app.models.sensor import Sensor

SENSOR_ID = "SL-0001"
DEMO_PREFIX = "demo:"
# Версия в метке: при смене модели старые демо-показания пересоздаются
DEMO_TAG = "demo: greenhouse tomatoes v2"
STEP = timedelta(minutes=30)
HISTORY = timedelta(days=15)
LOCAL = timedelta(hours=5)       # Усть-Каменогорск, UTC+5
REFRESH_S = 600

log = logging.getLogger(__name__)


def _r(*key) -> random.Random:
    """Генератор, зависящий только от ключа: значения не меняются между запусками."""
    return random.Random("/".join(map(str, key)))


def _watering(day: int) -> Optional[tuple[float, float]]:
    """(час полива, насколько щедро: пик влажности) или None, если в этот день не поливали."""
    r = _r("water", day)
    if r.random() > 0.6:
        return None
    return 7 + r.random() * 4, 33 + r.random() * 7


def _feeding(day: int) -> bool:
    """Подкормка — вместе с поливом, примерно раз в неделю."""
    return _watering(day) is not None and _r("feed", day).random() < 0.2


def _last_event(local_h: float, has_event, back_days: int) -> tuple[float, Optional[tuple]]:
    """Часы с последнего события (полива/подкормки) и его параметры; has_event(day) -> (час, …) | None."""
    day = int(local_h // 24)
    for d in range(day, day - back_days, -1):
        ev = has_event(d)
        if ev:
            at = d * 24 + ev[0]
            if at <= local_h:
                return local_h - at, ev
    return back_days * 24.0, None


def greenhouse_reading(ts: datetime) -> Optional[dict]:
    """Показание на момент ts или None, если пакет «потерялся»."""
    local_h = (ts + LOCAL).timestamp() / 3600
    day, hour = int(local_h // 24), local_h % 24
    slot = _r("slot", int(ts.timestamp()))

    # Связь: случайные потери и редкие окна, когда хаб молчит
    outage = _r("outage", day)
    if outage.random() < 0.15:
        start = outage.random() * 24
        if start <= hour < start + 1 + outage.random() * 0.5:
            return None
    if slot.random() < 0.04:
        return None

    # Погода дня: пасмурно — прохладнее и меньше суточный размах
    sun = _r("sun", day).random()
    mean_t = 19.5 + 3 * sun
    amp = 1.5 + 3.5 * sun
    temp = mean_t + amp * math.sin(2 * math.pi * (hour - 9) / 24) + slot.gauss(0, 0.35)

    since_w, water = _last_event(local_h, _watering, 6)
    peak = water[1] if water else 30
    tau = 34 - 10 * sun                     # в солнечный день горшок сохнет быстрее
    moisture = 21 + (peak - 21) * math.exp(-since_w / tau) + slot.gauss(0, 0.6)

    since_f, _ = _last_event(local_h, lambda d: _watering(d) if _feeding(d) else None, 14)
    drift = 0.08 * math.sin(2 * math.pi * local_h / (24 * 9))   # медленный дрейф электрода
    ph = 6.5 + drift - 0.18 * math.exp(-since_f / 40) + slot.gauss(0, 0.05)
    ec = (0.8 + 0.6 * math.exp(-since_f / 55)) * (30 / max(moisture, 10)) ** 0.6 + slot.gauss(0, 0.04)

    # Редкий выброс: капля на электродах или плохой контакт
    if slot.random() < 0.006:
        ec *= 1.7
    elif slot.random() < 0.006:
        moisture += 9

    return {
        "soil_moisture": round(moisture, 1),
        "soil_temperature": round(temp, 1),
        "ph": round(ph, 2),
        "electrical_conductivity": round(max(ec, 0.05), 2),
    }


def fill(db) -> int:
    """Дописывает демо-показания от последнего до текущего момента. Возвращает число строк."""
    sensor = db.get(Sensor, SENSOR_ID)
    if sensor is None:
        return 0
    mine = db.query(SensorReading).filter(SensorReading.sensor_id == SENSOR_ID)
    is_demo = SensorReading.gas_composition.like(f"{DEMO_PREFIX}%")
    if mine.filter(or_(SensorReading.gas_composition.is_(None), ~is_demo)).first():
        # Пришли настоящие пакеты — демо больше не нужно
        mine.filter(is_demo).delete(synchronize_session=False)
        db.commit()
        return 0
    # Демо прошлой версии пересоздаётся с нуля
    mine.filter(is_demo, SensorReading.gas_composition != DEMO_TAG).delete(synchronize_session=False)
    db.commit()

    now = datetime.now(timezone.utc)
    last = (mine.with_entities(SensorReading.timestamp)
            .order_by(SensorReading.timestamp.desc()).first())
    start = now - HISTORY
    if last:
        last_ts = last[0] if last[0].tzinfo else last[0].replace(tzinfo=timezone.utc)
        start = last_ts + STEP
    # Сетка кратна шагу — значения не зависят от момента запуска
    step_s = STEP.total_seconds()
    t = datetime.fromtimestamp(math.ceil(start.timestamp() / step_s) * step_s, timezone.utc)
    rows = []
    while t <= now:
        values = greenhouse_reading(t)
        if values:
            rows.append(SensorReading(sensor_id=SENSOR_ID, field_id=sensor.field_id, timestamp=t,
                                      gas_composition=DEMO_TAG, **values))
        t += STEP
    db.add_all(rows)
    db.commit()
    return len(rows)


def _loop():
    while True:
        try:
            with SessionLocal() as db:
                n = fill(db)
            if n:
                log.info("demo sensor: +%d readings", n)
        except Exception:
            log.exception("demo sensor fill failed")
        time.sleep(REFRESH_S)


def start() -> None:
    threading.Thread(target=_loop, name="demo-sensor", daemon=True).start()


if __name__ == "__main__":
    base = datetime(2026, 11, 20, tzinfo=timezone.utc)
    slots = [base + STEP * i for i in range(48 * 15)]
    vals = [greenhouse_reading(t) for t in slots]
    got = [v for v in vals if v]
    m = [v["soil_moisture"] for v in got]
    t = [v["soil_temperature"] for v in got]
    assert 0.9 < len(got) / len(vals) < 0.99, len(got) / len(vals)       # есть пропуски
    assert 18 < min(m) < 26 and 32 < max(m) < 50, (min(m), max(m))
    assert all(13 < x < 29 for x in t)
    assert all(6.0 < v["ph"] < 6.9 for v in got)
    assert all(0.4 < v["electrical_conductivity"] < 3.0 for v in got)
    waterings = [d for d in range(int(((base + LOCAL).timestamp() / 3600) // 24), int(((base + LOCAL).timestamp() / 3600) // 24) + 15) if _watering(d)]
    assert 5 <= len(waterings) <= 13, len(waterings)                     # не каждый день
    assert greenhouse_reading(slots[5]) == greenhouse_reading(slots[5])   # детерминизм
    print(f"demo_sensor: ok, {len(got)}/{len(vals)} пакетов, влажность {min(m)}–{max(m)}, "
          f"t {min(t)}–{max(t)}, поливов {len(waterings)}/15")
