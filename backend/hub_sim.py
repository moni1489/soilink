"""Имитация LinkEdge-хаба: шлёт на вебхук такие же пакеты, как хаб из теплицы.
Вкладка «Датчики» покажет их у датчика, которому в карточке вписан тот же DevEUI.
Запуск из backend/:  python hub_sim.py [URL] [--dev-eui 24e124...] [--every 600] [--backfill 7] [--once]"""
import argparse
import json
import math
import random
import time
import urllib.request
from datetime import datetime, timedelta, timezone

STEP = timedelta(minutes=10)  # шаг истории при --backfill, как у LoRaWAN-датчика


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


def packet(dev_eui: str, ts: datetime) -> dict:
    r = reading_at(ts)
    return {
        "dev_eui": dev_eui,  # хаб шлёт нижним регистром без разделителей
        "time": ts.strftime("%Y-%m-%dT%H:%M:%S.%f000Z"),  # хаб пишет время в наносекундах и с Z
        "is_valid": True,
        "decoded_data": {
            "ph": r["ph"],
            "temperature_c": r["soil_temperature"],
            "moisture_pct": r["soil_moisture"],
            "ec_us_cm": round(r["electrical_conductivity"] * 1000),  # хаб даёт µS/cm, бэкенд делит на 1000
        },
    }


def send(url: str, pkt: dict) -> str:
    req = urllib.request.Request(url, json.dumps(pkt).encode(), {"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=15) as resp:
        return resp.read().decode()


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("url", nargs="?", default="http://localhost:8000")
    ap.add_argument("--dev-eui", default="24e124aabbcc0001")
    ap.add_argument("--every", type=int, default=600, help="секунд между пакетами (хаб: 10 мин)")
    ap.add_argument("--backfill", type=float, default=0, help="сначала дослать историю за N дней")
    ap.add_argument("--once", action="store_true")
    a = ap.parse_args()
    url = a.url.rstrip("/") + "/api/readings/linkedge"

    now = datetime.now(timezone.utc)
    ts = now - timedelta(days=a.backfill)
    while ts < now - STEP / 2:
        send(url, packet(a.dev_eui, ts))
        ts += STEP
    if a.backfill:
        print(f"история за {a.backfill:g} дн. отправлена")

    while True:
        pkt = packet(a.dev_eui, datetime.now(timezone.utc))
        print(json.dumps(pkt, ensure_ascii=False))
        try:
            print("→", send(url, pkt))
        except OSError as e:  # сервер спит/недоступен — как хаб, пробуем в следующий раз
            print("✗", e)
        if a.once:
            break
        time.sleep(a.every)
