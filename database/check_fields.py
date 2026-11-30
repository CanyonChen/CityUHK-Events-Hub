"""Check the expected number of non-generated columns in each ticketing table."""
import os
import subprocess
import sys
from mysql_client import find_mysql

MYSQL = find_mysql()
DB_HOST = os.environ.get("DB_HOST", "127.0.0.1")
DB_PORT = os.environ.get("DB_PORT", "3306")
DB_USER = os.environ.get("DB_USER", "root")
DB_NAME = os.environ.get("DB_NAME", "ticketing_system")
EXPECTED = {
    "users": 6, "role_assignments": 6, "venues": 6, "seats": 7, "events": 5,
    "event_media": 6, "performances": 11, "price_tiers": 5, "session_seats": 8,
    "orders": 12, "order_items": 5, "payment_attempts": 9, "payment_notifications": 9,
    "tickets": 5, "checkins": 4, "refunds": 9, "audit_logs": 9,
}

sql = ("SELECT table_name, COUNT(*) AS cols, "
       "SUM(CASE WHEN is_generated='ALWAYS' THEN 1 ELSE 0 END) AS gen "
       f"FROM information_schema.columns WHERE table_schema='{DB_NAME}' "
       "GROUP BY table_name ORDER BY table_name;")
env = os.environ.copy()
if env.get("DB_PASSWORD"):
    env["MYSQL_PWD"] = env["DB_PASSWORD"]
p = subprocess.run([MYSQL, "-u", DB_USER, "-h", DB_HOST, "-P", DB_PORT, "--default-character-set=utf8mb4",
                    "-e", sql], capture_output=True, text=True, encoding="utf-8", errors="replace", env=env)
if p.returncode != 0:
    print("Query failed:", p.stderr)
    sys.exit(1)

rows = {}
for line in p.stdout.strip().splitlines()[1:]:
    parts = line.split("\t")
    if len(parts) == 3:
        rows[parts[0]] = (int(parts[1]), int(parts[2]))

ok = True
print(f"{'Table':<26}{'Total':>6}{'Generated':>11}{'Business':>10}{'Expected':>10}  Result")
for t, exp in EXPECTED.items():
    if t not in rows:
        print(f"{t:<26}{'Missing':>5}")
        ok = False
        continue
    total, gen = rows[t]
    biz = total - gen
    status = "OK" if biz == exp else "MISMATCH"
    if biz != exp:
        ok = False
    print(f"{t:<26}{total:>6}{gen:>11}{biz:>10}{exp:>10}  {status}")

extra = set(rows) - set(EXPECTED)
if extra:
    print("Extra tables:", extra)
    ok = False

print("\n=== Column count check", "PASS" if ok else "FAIL", "===")
sys.exit(0 if ok else 1)
