#!/usr/bin/env bash
# Update the recorder running as inverk-recorder.service on a Linux VPS to the published recorder.py.
# Usage: curl -fsSL https://inverk-clips.lovable.app/recorder/update-vps.sh | sudo bash
# Keeps the unit, its user, config and token; replaces only the script file in place (owner/mode preserved) and keeps a .bak.
set -euo pipefail
APP="${1:-https://inverk-clips.lovable.app}"
UNIT="${2:-inverk-recorder.service}"
[ "$(id -u)" = 0 ] || { echo "Запустите через sudo"; exit 1; }
systemctl cat "$UNIT" >/dev/null 2>&1 || { echo "Служба $UNIT не найдена"; exit 1; }
EXEC="$(systemctl show -p ExecStart --value "$UNIT")"
SCRIPT="$(printf '%s\n' "$EXEC" | grep -oE '/[^ ;]*recorder[^ ;]*\.py' | head -1 || true)"
[ -n "$SCRIPT" ] && [ -f "$SCRIPT" ] || { echo "Не нашёл скрипт рекордера в ExecStart: $EXEC"; exit 1; }
TMP="$(mktemp)"; trap 'rm -f "$TMP"' EXIT
curl -fsSL "$APP/recorder/recorder.py" -o "$TMP"
python3 -m py_compile "$TMP"
NEW="$(grep -m1 '^VERSION' "$TMP" | cut -d'"' -f2)"; OLD="$(grep -m1 '^VERSION' "$SCRIPT" | cut -d'"' -f2 || true)"
cp -p "$SCRIPT" "$SCRIPT.bak"
cat "$TMP" > "$SCRIPT"   # in place: keeps owner and permissions of the existing file
# speech_select.py sits next to the recorder (opt-in --speech); refresh it too when present.
DIR="$(dirname "$SCRIPT")"
if [ -f "$DIR/speech_select.py" ] && curl -fsSL "$APP/recorder/speech_select.py" -o "$TMP" && python3 -m py_compile "$TMP"; then
  cp -p "$DIR/speech_select.py" "$DIR/speech_select.py.bak"; cat "$TMP" > "$DIR/speech_select.py"
fi
systemctl restart "$UNIT"
sleep 5
echo "Рекордер: $OLD → $NEW ($SCRIPT), резервная копия: $SCRIPT.bak"
systemctl --no-pager --lines=5 status "$UNIT" || true
echo "Готово. В приложении, разделе «Эфиры», через ~30 с рекордер покажет «на связи»."
