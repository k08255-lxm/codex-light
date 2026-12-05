from pathlib import Path
import sys

# Codex can probe the optional server while its dependencies are being installed.
if not (Path(sys.prefix).parent / "installed").is_file():
    sys.exit("Windows-MCP installation is incomplete")

from windows_mcp.__main__ import main

main()
