"""Демо-поток показаний для теплицы, пока устройство не подключено к этому деплою.
Показания дописываются до текущего момента при каждом запросе к /api/sensors —
так поток не рвётся, даже если хостинг усыпил сервер. Выключить: DEMO_STREAM=0."""
import math
import os
import random
from datetime import datetime, timedelta, timezone

from sqlalchemy.orm import Session

DEMO_ID = "SL-DEMO"
STEP = timedelta(minutes=10)
HISTORY = timedelta(days=7)


def reading_at(ts: datetime) -> dict:
    """Профиль теплицы: суточный ход температуры, полив в 06:00, медленный дрейф pH."""
    rnd = random.Random(int(ts.timestamp()))
    h = ts.astimezone(timezone(timedelta(hours=5))).hour + ts.minute / 60  # местное время теплицы
    since_watering = (h - 6) % 24
    moisture = 24 + 14 * math.exp(-since_watering / 14) + rnd.gauss(0, 0.4)
    return dict(
        soil_temperature=round(20 + 3 * math.sin(2 * math.pi * (h - 9) / 24) + rnd.gauss(0, 0.15), 1),
        soil_moisture=round(moisture, 1),
        ph=round(6.4 + 0.05 * math.sin(ts.timestamp() / 86400 / 3) + rnd.gauss(0, 0.03), 2),
        electrical_conductivity=round(1.1 + 0.012 * (38 - moisture) + rnd.gauss(0, 0.02), 2),
    )


def fill(db: Session):
    if os.getenv("DEMO_STREAM", "1") != "1":
        return
    # модели импортируем здесь: reading_at берёт симулятор хаба (hub_sim.py), ему база не нужна
    from app.models.reading import SensorReading
    from app.models.sensor import Sensor
    sensor = db.get(Sensor, DEMO_ID)
    if not sensor:
        sensor = Sensor(id=DEMO_ID, name="Теплица · грядка 1", field_id="f-1", model="демо-поток", depth_cm=15,
                        notes="Синтетические показания по профилю теплицы до подключения хаба к этому деплою.")
        db.add(sensor)
    now = datetime.now(timezone.utc)
    last = (db.query(SensorReading.timestamp).filter(SensorReading.sensor_id == DEMO_ID)
            .order_by(SensorReading.timestamp.desc()).first())
    if last:
        ts = (last[0] if last[0].tzinfo else last[0].replace(tzinfo=timezone.utc)) + STEP
    else:
        ts = now - HISTORY
    ts = max(ts, now - HISTORY)
    ts = ts.replace(minute=ts.minute - ts.minute % 10, second=0, microsecond=0)
    while ts <= now:
        db.add(SensorReading(sensor_id=DEMO_ID, field_id=sensor.field_id, timestamp=ts,
                             gas_composition="n/a", **reading_at(ts)))
        ts += STEP
    db.commit()


if __name__ == "__main__":
    t0 = datetime(2026, 12, 3, 1, 0, tzinfo=timezone.utc)  # 06:00 местного — сразу после полива
    wet, dry = reading_at(t0), reading_at(t0 - timedelta(minutes=10))
    assert wet["soil_moisture"] > 36 and dry["soil_moisture"] < 27, (wet, dry)
    assert all(5.5 < reading_at(t0 + timedelta(hours=i))["ph"] < 7.5 for i in range(48))
    print("ok", wet, dry)
