#!/bin/bash
# Double-click to start Job Apply. Keep the window that opens; it closes the app when you close it.
cd "$(dirname "$0")" || exit 1
if ! command -v python3 >/dev/null 2>&1; then
  osascript -e 'display dialog "Python 3 is not installed. Install it from https://www.python.org/downloads and open this again." with title "Job Apply" buttons {"OK"} default button "OK"' >/dev/null
  exit 1
fi
exec python3 launcher.py
