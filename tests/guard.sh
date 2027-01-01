#!/bin/sh
# Runs the real fan watchdog script with a fake systemctl.
cd "$(dirname "$0")" || exit 1
t=$(mktemp -d); trap 'rm -rf "$t"' EXIT
python -B -c "import sys; sys.path.insert(0, '../py_modules'); from deck_command.fan import GUARD_SCRIPT; sys.stdout.write(GUARD_SCRIPT)" | tr -d '\r' > "$t/guard"
printf '#!/bin/sh\necho "$@" >> "%s/calls"\n' "$t" > "$t/systemctl"; chmod +x "$t/systemctl"
PATH="$t:$PATH"; GUARD_INTERVAL=0.3; export PATH GUARD_INTERVAL
echo 3000 > "$t/fan"; : > "$t/calls"; fail=0
check() { if [ "$2" = "$3" ]; then echo "ok   $1"; else echo "FAIL $1: '$2' != '$3'"; fail=1; fi; }

touch "$t/beat"
sh -c "$(cat "$t/guard")" guard "$t/beat" "$t/fan" 1 & pid=$!
sleep 2
check "fresh heartbeat leaves the fan alone" "$(cat "$t/fan")" 3000
touch -d '1 minute ago' "$t/beat"; wait $pid
check "stale heartbeat returns the fan" "$(cat "$t/fan")" 0
check "Valve's service is started" "$(cat "$t/calls")" "start jupiter-fan-control.service"

echo 3000 > "$t/fan"; : > "$t/calls"; rm "$t/beat"
sh -c "$(cat "$t/guard")" guard "$t/beat" "$t/fan" 0
check "missing heartbeat returns the fan" "$(cat "$t/fan")" 0
check "a service the user had off stays off" "$(cat "$t/calls")" ""
exit $fail
