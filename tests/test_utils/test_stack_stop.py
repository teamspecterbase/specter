
import pytest

from specter.utils import stack_stop


@pytest.mark.parametrize(
    "cmd,expect",
    [
        (r"python -m specter.main run rook", True),
        (r"C:\py\python.exe -m specter.main worker x", True),
        (r"python -m specter.main api --host 0.0.0.0", True),
        (r"python -m specter.main talk rook", True),
        (r"python -m specter.main stop", False),
        (r"python -m specter.main setup", False),
        (r"python -m specter.inference_gateway", True),
        (r"py -m specter.inference_gateway", True),
        (r"pytest tests/", False),
    ],
)
def test_stack_cmdline_patterns(cmd: str, expect: bool) -> None:
    m1 = stack_stop._MAIN_SUBCOMMANDS.search(cmd)
    m2 = stack_stop._GATEWAY_MOD.search(cmd)
    assert bool(m1 or m2) is expect


def test_stack_cmdline_does_not_match_substring_false_positive() -> None:
    assert stack_stop._MAIN_SUBCOMMANDS.search("specter.main runner") is None
