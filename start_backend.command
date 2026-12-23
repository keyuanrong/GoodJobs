#!/bin/sh
cd "$(dirname "$0")" || exit 1
for interpreter in python3 python python3.13 python3.12 python3.11 python3.10; do
    if "$interpreter" -c 'import sys; sys.exit(sys.version_info < (3, 10))' 2>/dev/null; then
        exec "$interpreter" launch.py
    fi
done
echo "请先安装 Python 3.10 或更高版本，然后再次启动。"
exit 1
