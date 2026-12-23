"""Keep user data outside the read-only desktop bundle and the original source checkout."""

import os
from pathlib import Path
import sys


RESOURCE_ROOT = Path(__file__).resolve().parent


def desktop_folder() -> Path:
    if sys.platform == 'darwin':
        return Path.home() / 'Library' / 'Application Support' / 'GoodJobs'
    if sys.platform == 'win32':
        return Path(os.environ.get('LOCALAPPDATA') or Path.home() / 'AppData' / 'Local') / 'GoodJobs'
    return Path.home() / '.local' / 'share' / 'GoodJobs'


USER_ROOT = desktop_folder() if os.environ.get('GOODJOBS_DESKTOP') == '1' else RESOURCE_ROOT
