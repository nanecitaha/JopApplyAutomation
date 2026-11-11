"""Locate desktop dependencies for PDF conversion."""

import os
import shutil
import sys
from pathlib import Path


def find_libreoffice():
    if sys.platform == 'win32':
        for variable in ('ProgramW6432', 'ProgramFiles', 'ProgramFiles(x86)'):
            directory = os.environ.get(variable)
            if directory:
                executable = Path(directory) / 'LibreOffice' / 'program' / 'soffice.exe'
                if executable.is_file():
                    return str(executable)
    elif sys.platform == 'darwin':
        executable = Path('/Applications/LibreOffice.app/Contents/MacOS/soffice')
        if executable.is_file():
            return str(executable)
    return shutil.which('soffice')
