from __future__ import annotations

import re

from specter.__version__ import __version__
from specter.main import _app_version


def test_version_is_semver() -> None:
    assert re.match(r"^\d+\.\d+\.\d+(-beta\.\d+)?$", __version__)


def test_app_version_matches_single_source() -> None:
    assert _app_version() == __version__
