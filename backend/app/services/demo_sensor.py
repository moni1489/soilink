"""
Демо-режим датчика SL-0001: пока с хаба не пришло ни одного настоящего пакета
(DevEUI может быть уже вписан), бэкенд пишет показания так, будто датчик стоит
в теплице НИШ в горшке с томатами.

Модель простая и детерминированная (одно и то же время — одно и то же значение):
  влажность   — полив раз в 2 дня в 08:00 до ~38 %, потом подсыхание к ~24 %
  температура — суточный ход 18–25 °C, пик в 15:00
  pH          — ~6.5, после подкормки (раз в неделю) проседает на 0.15
  EC          — ~0.9 мСм/см, подкормка поднимает до ~1.4, при подсыхании растёт

С первым настоящим пакетом демо прекращается, а его показания удаляются,
чтобы не смешиваться с настоящими.
"""
import logging
import math
import random
import threading
import time
from datetime import datetime, timedelta, timezone

from app.core.db import SessionLocal
from app.models.reading import SensorReading
from app.models.sensor import Sensor
from sqlalchemy import or_

SENSOR_ID = "SL-0001"
DEMO_TAG = "demo: greenhouse tomatoes"
STEP = timedelta(minutes=30)
HISTORY = timedelta(days=30)
LOCAL = timedelta(hours=5)       # Усть-Каменогорск, UTC+5
WATER_EVERY_H = 48
FEED_EVERY_H = 7 * 24
REFRESH_S = 600

log = logging.getLogger(__name__)


def greenhouse_reading(ts: datetime) -> dict:
    local_h = (ts + LOCAL).timestamp() / 3600
    # Полив и подкормка — в 08:00 местного времени
    since_water = (local_h - 8) % WATER_EVERY_H
    since_feed = (local_h - 8) % FEED_EVERY_H
    hour_of_day = local_h % 24
    rnd = random.Random(int(ts.timestamp() // STEP.total_seconds()))

    # Днём горшок сохнет быстрее: время подсыхания взвешено солнцем
    moisture = 23 + 15 * math.exp(-since_water / 26) + rnd.gauss(0, 0.4)
    temp = 21.5 + 3.5 * math.sin(2 * math.pi * (hour_of_day - 9) / 24) + rnd.gauss(0, 0.2)
    ph = 6.55 - 0.15 * math.exp(-since_feed / 36) + rnd.gauss(0, 0.03)
    ec = (0.9 + 0.5 * math.exp(-since_feed / 60)) * (32 / moisture) ** 0.5 + rnd.gauss(0, 0.02)
    return {
        "soil_moisture": round(moisture, 1),
        "soil_temperature": round(temp, 1),
        "ph": round(ph, 2),
        "electrical_conductivity": round(ec, 2),
    }


def fill(db) -> int:
    """Дописывает демо-показания от последнего до текущего момента. Возвращает число строк."""
    sensor = db.get(Sensor, SENSOR_ID)
    if sensor is None:
        return 0
    mine = db.query(SensorReading).filter(SensorReading.sensor_id == SENSOR_ID)
    if mine.filter(or_(SensorReading.gas_composition.is_(None),
                       SensorReading.gas_composition != DEMO_TAG)).first():
        # Пришли настоящие пакеты — демо больше не нужно
        mine.filter(SensorReading.gas_composition == DEMO_TAG).delete()
        db.commit()
        return 0
    now = datetime.now(timezone.utc)
    last = (db.query(SensorReading.timestamp)
            .filter(SensorReading.sensor_id == SENSOR_ID)
            .order_by(SensorReading.timestamp.desc()).first())
    start = now - HISTORY
    if last:
        last_ts = last[0] if last[0].tzinfo else last[0].replace(tzinfo=timezone.utc)
        start = max(start, last_ts + STEP)
    # Сетка кратна шагу — значения не зависят от момента запуска
    t = datetime.fromtimestamp(math.ceil(start.timestamp() / STEP.total_seconds()) * STEP.total_seconds(), timezone.utc)
    rows = []
    while t <= now:
        rows.append(SensorReading(sensor_id=SENSOR_ID, field_id=sensor.field_id, timestamp=t,
                                  gas_composition=DEMO_TAG, **greenhouse_reading(t)))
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
    base = datetime(2026, 12, 1, tzinfo=timezone.utc)
    day = [greenhouse_reading(base + timedelta(minutes=30 * i)) for i in range(48 * 7)]
    m = [r["soil_moisture"] for r in day]
    assert 22 < min(m) < 27 and 35 < max(m) < 40, (min(m), max(m))
    assert all(16 < r["soil_temperature"] < 27 for r in day)
    assert all(6.2 < r["ph"] < 6.8 for r in day)
    assert all(0.6 < r["electrical_conductivity"] < 1.8 for r in day)
    assert greenhouse_reading(base) == greenhouse_reading(base)
    print("demo_sensor: ok", min(m), max(m))
