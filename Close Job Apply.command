#!/bin/bash
# Double-click to close Job Apply and everything it started.
cd "$(dirname "$0")" || exit 1
exec python3 launcher.py --stop
