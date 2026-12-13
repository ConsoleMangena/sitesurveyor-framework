"""The workbench API listens where it is told, and nowhere else by accident.

The desktop sidecar must never become reachable from the network, and the
hosted image must never come up on loopback and silently fail its health check.
Both come down to these two functions.
"""

from src.api.bind import DEFAULT_PORT, bind_host, bind_port


def test_sidecar_stays_on_loopback():
    assert bind_host({}) == "127.0.0.1"


def test_a_platform_port_means_listen_on_every_interface():
    assert bind_host({"PORT": "8080"}) == "0.0.0.0"


def test_an_explicit_host_wins_over_the_platform_default():
    assert bind_host({"PORT": "8080", "ENGINE_API_HOST": "::"}) == "::"
    assert bind_host({"ENGINE_API_HOST": "127.0.0.1", "PORT": "8080"}) == "127.0.0.1"


def test_port_falls_back_to_the_platform_then_the_default():
    assert bind_port({}) == DEFAULT_PORT
    assert bind_port({"PORT": "8080"}) == 8080
    # The sidecar's own variable outranks the platform's, which is what the
    # dev scripts and the desktop shell both rely on.
    assert bind_port({"ENGINE_API_PORT": "8771", "PORT": "8080"}) == 8771


def test_a_bad_port_fails_loudly_instead_of_binding_something_else():
    try:
        bind_port({"PORT": "eighty"})
    except SystemExit as error:
        assert "eighty" in str(error)
    else:  # pragma: no cover - the assertion below is the point
        raise AssertionError("a non-numeric port must not be accepted")
