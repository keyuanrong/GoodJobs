"""Start the local console with a project-local Python environment on first use."""

from pathlib import Path
import os
import subprocess
import sys
import threading
import time
import urllib.request
import webbrowser

ROOT = Path(__file__).resolve().parent
URL = 'http://127.0.0.1:8000/'
VENV = ROOT / '.venv'
PYTHON = VENV / ('Scripts/python.exe' if os.name == 'nt' else 'bin/python')


def ensure_environment():
    if sys.version_info < (3, 10):
        raise SystemExit('请先安装 Python 3.10 或更高版本。')
    if not PYTHON.is_file():
        print('正在为 GoodJobs 创建本地运行环境…', flush=True)
        subprocess.run([sys.executable, '-m', 'venv', str(VENV)], check=True)
    requirements = ROOT / 'requirements.txt'
    marker = VENV / 'goodjobs-requirements.txt'
    if not marker.exists() or marker.read_bytes() != requirements.read_bytes():
        print('正在安装依赖，请保持网络连接…', flush=True)
        subprocess.run([str(PYTHON), '-m', 'pip', 'install', '-r', str(requirements)], check=True)
        marker.write_bytes(requirements.read_bytes())


def is_running():
    try:
        with urllib.request.urlopen(URL + 'client-config', timeout=1) as response:
            return b'"strategyRevision"' in response.read()
    except OSError:
        return False


def open_console():
    for _ in range(60):
        if is_running():
            webbrowser.open(URL)
            return
        time.sleep(0.25)


def main():
    os.chdir(ROOT)
    if is_running():
        webbrowser.open(URL)
        return
    ensure_environment()
    print(f'本地控制台 {URL}  运行时请保持窗口开启，按 Ctrl+C 停止。', flush=True)
    threading.Thread(target=open_console, daemon=True).start()
    try:
        raise SystemExit(subprocess.call([str(PYTHON), 'main.py']))
    except KeyboardInterrupt:
        pass


if __name__ == '__main__':
    main()
