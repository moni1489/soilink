"""Имитация LinkEdge-хаба: шлёт на вебхук такие же пакеты, как хаб из теплицы.
Запуск из backend/:  python hub_sim.py [URL] [--dev-eui 24e124...] [--every 600] [--once]"""
import argparse
import json
import urllib.request
from datetime import datetime, timezone

from app.services.demo_stream import reading_at  # тот же профиль теплицы: суточная температура, полив в 06:00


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
    import time

    ap = argparse.ArgumentParser()
    ap.add_argument("url", nargs="?", default="http://localhost:8000")
    ap.add_argument("--dev-eui", default="24e124aabbcc0001")
    ap.add_argument("--every", type=int, default=600, help="секунд между пакетами (хаб: 10 мин)")
    ap.add_argument("--once", action="store_true")
    a = ap.parse_args()
    url = a.url.rstrip("/") + "/api/readings/linkedge"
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
