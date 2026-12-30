"""Release version for specter (harness).

Bump manually in this file, or run::

    python scripts/bump_version.py patch   # 1.2.3 -> 1.2.4
    python scripts/bump_version.py minor   # 1.2.3 -> 1.3.0
    python scripts/bump_version.py major   # 1.2.3 -> 2.0.0
    python scripts/bump_version.py beta    # 1.2.3 -> 1.2.4-beta.1 -> 1.2.4-beta.2
    python scripts/bump_version.py final   # 1.2.4-beta.2 -> 1.2.4

How to release is in CONTRIBUTING.md.

The CLI ``specter version`` and Telegram ``/version`` report this value.
"""

__version__ = "0.2.0-beta.1"
