"""Unit tests for OS-abstracted InputDriver and mocked Win32 SendInput driver."""

from __future__ import annotations

import ctypes
import sys
from types import SimpleNamespace
from typing import Any

import pytest

from universal_remote.drivers import (
    AudioDriver,
    InputDriver,
    NoopAudioDriver,
    NoopInputDriver,
    NoopPowerDriver,
    PowerDriver,
    create_audio_driver,
    create_input_driver,
    create_power_driver,
)
from universal_remote.drivers.factory import (
    create_audio_driver as factory_create_audio_driver,
)
from universal_remote.drivers.factory import (
    create_input_driver as factory_create_input_driver,
)
from universal_remote.drivers.factory import (
    create_power_driver as factory_create_power_driver,
)
from universal_remote.drivers.linux import (
    LinuxAudioDriver,
    LinuxInputDriver,
    LinuxPowerDriver,
)
from universal_remote.drivers.macos import (
    MacOSAudioDriver,
    MacOSInputDriver,
    MacOSPowerDriver,
)
from universal_remote.drivers.windows import (
    INPUT,
    INPUT_KEYBOARD,
    INPUT_MOUSE,
    KEYEVENTF_EXTENDEDKEY,
    KEYEVENTF_KEYUP,
    KEYEVENTF_UNICODE,
    MOUSEEVENTF_HWHEEL,
    MOUSEEVENTF_LEFTDOWN,
    MOUSEEVENTF_LEFTUP,
    MOUSEEVENTF_MIDDLEDOWN,
    MOUSEEVENTF_MIDDLEUP,
    MOUSEEVENTF_MOVE,
    MOUSEEVENTF_RIGHTDOWN,
    MOUSEEVENTF_RIGHTUP,
    MOUSEEVENTF_WHEEL,
    VK_LWIN,
    VK_MEDIA_NEXT_TRACK,
    VK_MEDIA_PLAY_PAUSE,
    VK_MEDIA_PREV_TRACK,
    VK_MENU,
    VK_TAB,
    WindowsInputDriver,
)
from universal_remote.drivers.windows_power import WindowsPowerDriver


class FakeSendInput:
    """Captures mouse & keyboard INPUT structs passed to Win32 SendInput."""

    def __init__(self, fail_once: bool = False) -> None:
        self.batches: list[list[dict[str, int]]] = []
        self._fail_once = fail_once

    def __call__(self, count: int, inputs_ptr: Any, struct_size: int) -> int:
        assert struct_size == ctypes.sizeof(INPUT)
        if self._fail_once:
            self._fail_once = False
            raise OSError("Simulated SendInput failure")

        batch: list[dict[str, int]] = []
        for idx in range(count):
            item = inputs_ptr[idx]
            event_type = int(item.type)
            if event_type == INPUT_MOUSE:
                batch.append(
                    {
                        "type": event_type,
                        "dx": int(item.mi.dx),
                        "dy": int(item.mi.dy),
                        "mouseData": int(item.mi.mouseData),
                        "dwFlags": int(item.mi.dwFlags),
                    }
                )
            elif event_type == INPUT_KEYBOARD:
                batch.append(
                    {
                        "type": event_type,
                        "wVk": int(item.ki.wVk),
                        "wScan": int(item.ki.wScan),
                        "dwFlags": int(item.ki.dwFlags),
                    }
                )
            else:
                batch.append({"type": event_type})
        self.batches.append(batch)
        return count


def test_win32_input_struct_size_matches_platform_abi() -> None:
    expected = 40 if ctypes.sizeof(ctypes.c_void_p) == 8 else 28
    assert ctypes.sizeof(INPUT) == expected


def test_windows_driver_move_rel_sends_move_and_skips_zero_delta() -> None:
    fake = FakeSendInput()
    driver = WindowsInputDriver(send_input=fake)

    driver.move_rel(0, 0)
    assert fake.batches == []

    driver.move_rel(15, -8)
    assert fake.batches == [
        [
            {
                "type": INPUT_MOUSE,
                "dx": 15,
                "dy": -8,
                "mouseData": 0,
                "dwFlags": MOUSEEVENTF_MOVE,
            }
        ]
    ]


def test_windows_driver_mouse_buttons_click_down_up_and_validation() -> None:
    fake = FakeSendInput()
    driver = WindowsInputDriver(send_input=fake)

    driver.mouse_button("left", "click")
    driver.mouse_button("right", "click")
    driver.mouse_button("middle", "down")
    driver.mouse_button("middle", "up")

    assert [event["dwFlags"] for event in fake.batches[0]] == [
        MOUSEEVENTF_LEFTDOWN,
        MOUSEEVENTF_LEFTUP,
    ]
    assert [event["dwFlags"] for event in fake.batches[1]] == [
        MOUSEEVENTF_RIGHTDOWN,
        MOUSEEVENTF_RIGHTUP,
    ]
    assert [event["dwFlags"] for event in fake.batches[2]] == [MOUSEEVENTF_MIDDLEDOWN]
    assert [event["dwFlags"] for event in fake.batches[3]] == [MOUSEEVENTF_MIDDLEUP]

    with pytest.raises(ValueError):
        driver.mouse_button("thumb", "click")

    with pytest.raises(ValueError):
        driver.mouse_button("left", "double")


def test_windows_driver_scroll_encodes_signed_vertical_and_horizontal_deltas() -> None:
    fake = FakeSendInput()
    driver = WindowsInputDriver(send_input=fake)

    driver.scroll(0, 0)
    assert fake.batches == []

    driver.scroll(30, -120)
    assert len(fake.batches) == 1
    assert fake.batches[0] == [
        {
            "type": INPUT_MOUSE,
            "dx": 0,
            "dy": 0,
            "mouseData": (-120) & 0xFFFFFFFF,
            "dwFlags": MOUSEEVENTF_WHEEL,
        },
        {
            "type": INPUT_MOUSE,
            "dx": 0,
            "dy": 0,
            "mouseData": 30,
            "dwFlags": MOUSEEVENTF_HWHEEL,
        },
    ]


def test_windows_driver_type_text_unicode_surrogates_and_control_chars() -> None:
    fake = FakeSendInput()
    driver = WindowsInputDriver(send_input=fake)

    driver.type_text("")
    assert fake.batches == []

    # ASCII + accented Unicode + emoji surrogate pair + CRLF + Tab
    driver.type_text("Aé😀\r\n\t")
    assert len(fake.batches) == 1
    events = fake.batches[0]

    # Expected UTF-16 code units: 'A'(0x0041), 'é'(0x00E9), '😀'(0xD83D, 0xDE00), VK_RETURN, VK_TAB
    assert events == [
        {"type": INPUT_KEYBOARD, "wVk": 0, "wScan": 0x0041, "dwFlags": KEYEVENTF_UNICODE},
        {
            "type": INPUT_KEYBOARD,
            "wVk": 0,
            "wScan": 0x0041,
            "dwFlags": KEYEVENTF_UNICODE | KEYEVENTF_KEYUP,
        },
        {"type": INPUT_KEYBOARD, "wVk": 0, "wScan": 0x00E9, "dwFlags": KEYEVENTF_UNICODE},
        {
            "type": INPUT_KEYBOARD,
            "wVk": 0,
            "wScan": 0x00E9,
            "dwFlags": KEYEVENTF_UNICODE | KEYEVENTF_KEYUP,
        },
        {"type": INPUT_KEYBOARD, "wVk": 0, "wScan": 0xD83D, "dwFlags": KEYEVENTF_UNICODE},
        {
            "type": INPUT_KEYBOARD,
            "wVk": 0,
            "wScan": 0xD83D,
            "dwFlags": KEYEVENTF_UNICODE | KEYEVENTF_KEYUP,
        },
        {"type": INPUT_KEYBOARD, "wVk": 0, "wScan": 0xDE00, "dwFlags": KEYEVENTF_UNICODE},
        {
            "type": INPUT_KEYBOARD,
            "wVk": 0,
            "wScan": 0xDE00,
            "dwFlags": KEYEVENTF_UNICODE | KEYEVENTF_KEYUP,
        },
        {"type": INPUT_KEYBOARD, "wVk": 0x0D, "wScan": 0, "dwFlags": 0},
        {"type": INPUT_KEYBOARD, "wVk": 0x0D, "wScan": 0, "dwFlags": KEYEVENTF_KEYUP},
        {"type": INPUT_KEYBOARD, "wVk": 0x09, "wScan": 0, "dwFlags": 0},
        {"type": INPUT_KEYBOARD, "wVk": 0x09, "wScan": 0, "dwFlags": KEYEVENTF_KEYUP},
    ]


def test_windows_driver_press_key_chords_extended_flags_and_validation() -> None:
    fake = FakeSendInput()
    driver = WindowsInputDriver(send_input=fake)

    # Single extended key (right arrow)
    driver.press_key("right")
    assert fake.batches[0] == [
        {"type": INPUT_KEYBOARD, "wVk": 0x27, "wScan": 0, "dwFlags": KEYEVENTF_EXTENDEDKEY},
        {
            "type": INPUT_KEYBOARD,
            "wVk": 0x27,
            "wScan": 0,
            "dwFlags": KEYEVENTF_EXTENDEDKEY | KEYEVENTF_KEYUP,
        },
    ]

    # Modifier chord with duplicate mod deduped, pressed in order and released in reverse
    driver.press_key("C", ["ctrl", "shift", "ctrl"])
    assert fake.batches[1] == [
        {"type": INPUT_KEYBOARD, "wVk": 0x11, "wScan": 0, "dwFlags": 0},
        {"type": INPUT_KEYBOARD, "wVk": 0x10, "wScan": 0, "dwFlags": 0},
        {"type": INPUT_KEYBOARD, "wVk": 0x43, "wScan": 0, "dwFlags": 0},
        {"type": INPUT_KEYBOARD, "wVk": 0x43, "wScan": 0, "dwFlags": KEYEVENTF_KEYUP},
        {"type": INPUT_KEYBOARD, "wVk": 0x10, "wScan": 0, "dwFlags": KEYEVENTF_KEYUP},
        {"type": INPUT_KEYBOARD, "wVk": 0x11, "wScan": 0, "dwFlags": KEYEVENTF_KEYUP},
    ]

    # Win modifier includes KEYEVENTF_EXTENDEDKEY
    driver.press_key("d", ["win"])
    assert fake.batches[2][0] == {
        "type": INPUT_KEYBOARD,
        "wVk": 0x5B,
        "wScan": 0,
        "dwFlags": KEYEVENTF_EXTENDEDKEY,
    }
    assert fake.batches[2][-1] == {
        "type": INPUT_KEYBOARD,
        "wVk": 0x5B,
        "wScan": 0,
        "dwFlags": KEYEVENTF_EXTENDEDKEY | KEYEVENTF_KEYUP,
    }

    with pytest.raises(ValueError):
        driver.press_key("unknown_key")

    with pytest.raises(ValueError):
        driver.press_key("a", ["super_invalid"])


def test_windows_driver_media_keys_and_seek_modes() -> None:
    fake = FakeSendInput()
    driver = WindowsInputDriver(send_input=fake, seek_mode="arrows")

    driver.media_key("play_pause")
    driver.media_key("next")
    driver.media_key("prev")
    driver.media_key("seek_fwd")
    driver.media_key("seek_back")

    assert [batch[0]["wVk"] for batch in fake.batches] == [
        VK_MEDIA_PLAY_PAUSE,
        VK_MEDIA_NEXT_TRACK,
        VK_MEDIA_PREV_TRACK,
        0x27,  # VK_RIGHT
        0x25,  # VK_LEFT
    ]
    assert fake.batches[0][1]["dwFlags"] == KEYEVENTF_KEYUP

    jl_fake = FakeSendInput()
    jl_driver = WindowsInputDriver(send_input=jl_fake, seek_mode="jl")
    jl_driver.media_key("seek_fwd")
    jl_driver.media_key("seek_back")
    assert [batch[0]["wVk"] for batch in jl_fake.batches] == [0x4C, 0x4A]  # L, J

    with pytest.raises(ValueError):
        driver.media_key("eject")

    with pytest.raises(ValueError):
        WindowsInputDriver(send_input=fake, seek_mode="invalid")  # type: ignore[arg-type]


def test_windows_driver_release_held_keys_releases_stuck_buttons_and_modifiers() -> None:
    fake = FakeSendInput()
    driver = WindowsInputDriver(send_input=fake)

    # Nothing held -> no-op
    driver.release_held_keys()
    assert fake.batches == []

    driver.mouse_button("left", "down")
    driver.mouse_button("right", "down")
    driver.mouse_button("right", "up")
    fake.batches.clear()

    driver.release_held_keys()
    assert len(fake.batches) == 1
    assert [event["dwFlags"] for event in fake.batches[0]] == [MOUSEEVENTF_LEFTUP]

    # Simulated SendInput failure mid-chord leaves modifiers tracked until release_held_keys()
    failing_fake = FakeSendInput(fail_once=True)
    failing_driver = WindowsInputDriver(send_input=failing_fake)
    with pytest.raises(OSError):
        failing_driver.press_key("f4", ["alt", "win"])

    failing_driver.release_held_keys()
    assert len(failing_fake.batches) == 1
    assert failing_fake.batches[0] == [
        {"type": INPUT_KEYBOARD, "wVk": 0x12, "wScan": 0, "dwFlags": KEYEVENTF_KEYUP},
        {
            "type": INPUT_KEYBOARD,
            "wVk": 0x5B,
            "wScan": 0,
            "dwFlags": KEYEVENTF_EXTENDEDKEY | KEYEVENTF_KEYUP,
        },
    ]

    # Calling a second time must be a no-op
    failing_fake.batches.clear()
    failing_driver.release_held_keys()
    assert failing_fake.batches == []


def test_noop_driver_and_factory_implement_input_driver_interface() -> None:
    noop = NoopInputDriver()
    assert isinstance(noop, InputDriver)
    noop.move_rel(5, -5)
    noop.mouse_button("left", "click")
    noop.scroll(0, 120)
    noop.type_text("hello")
    noop.press_key("enter", ["ctrl"])
    noop.media_key("play_pause")
    noop.window_action("show_desktop")
    noop.release_held_keys()

    selected = create_input_driver()
    assert isinstance(selected, InputDriver)


def test_windows_driver_window_action_alt_tab_lifecycle_and_release_stuck_alt() -> None:
    fake = FakeSendInput()
    driver = WindowsInputDriver(send_input=fake)

    # alt_tab_commit when Alt is not held is a safe no-op
    driver.window_action("alt_tab_commit")
    assert fake.batches == []

    # alt_tab_start holds Alt and taps Tab
    driver.window_action("alt_tab_start")
    assert fake.batches[0] == [
        {"type": INPUT_KEYBOARD, "wVk": VK_MENU, "wScan": 0, "dwFlags": 0},
        {"type": INPUT_KEYBOARD, "wVk": VK_TAB, "wScan": 0, "dwFlags": 0},
        {"type": INPUT_KEYBOARD, "wVk": VK_TAB, "wScan": 0, "dwFlags": KEYEVENTF_KEYUP},
    ]

    # alt_tab_next while Alt is already held only taps Tab
    driver.window_action("alt_tab_next")
    assert fake.batches[1] == [
        {"type": INPUT_KEYBOARD, "wVk": VK_TAB, "wScan": 0, "dwFlags": 0},
        {"type": INPUT_KEYBOARD, "wVk": VK_TAB, "wScan": 0, "dwFlags": KEYEVENTF_KEYUP},
    ]

    # alt_tab_commit releases held Alt
    driver.window_action("alt_tab_commit")
    assert fake.batches[2] == [
        {"type": INPUT_KEYBOARD, "wVk": VK_MENU, "wScan": 0, "dwFlags": KEYEVENTF_KEYUP},
    ]

    # Calling alt_tab_commit again is a no-op
    driver.window_action("alt_tab_commit")
    assert len(fake.batches) == 3

    # alt_tab_next when Alt is not yet held ensures Alt is pressed + taps Tab
    driver.window_action("alt_tab_next")
    assert fake.batches[3] == [
        {"type": INPUT_KEYBOARD, "wVk": VK_MENU, "wScan": 0, "dwFlags": 0},
        {"type": INPUT_KEYBOARD, "wVk": VK_TAB, "wScan": 0, "dwFlags": 0},
        {"type": INPUT_KEYBOARD, "wVk": VK_TAB, "wScan": 0, "dwFlags": KEYEVENTF_KEYUP},
    ]

    # Disconnect / safety timeout cleanup via release_held_keys() releases stuck Alt
    driver.release_held_keys()
    assert fake.batches[4] == [
        {"type": INPUT_KEYBOARD, "wVk": VK_MENU, "wScan": 0, "dwFlags": KEYEVENTF_KEYUP},
    ]

    # Subsequent release_held_keys() is a no-op
    driver.release_held_keys()
    assert len(fake.batches) == 5


def test_windows_driver_window_action_shortcuts_and_validation() -> None:
    fake = FakeSendInput()
    driver = WindowsInputDriver(send_input=fake)

    driver.window_action("show_desktop")
    driver.window_action("close_window")
    driver.window_action("FULLSCREEN")

    # show_desktop -> Win+D
    assert fake.batches[0] == [
        {"type": INPUT_KEYBOARD, "wVk": VK_LWIN, "wScan": 0, "dwFlags": KEYEVENTF_EXTENDEDKEY},
        {"type": INPUT_KEYBOARD, "wVk": 0x44, "wScan": 0, "dwFlags": 0},
        {"type": INPUT_KEYBOARD, "wVk": 0x44, "wScan": 0, "dwFlags": KEYEVENTF_KEYUP},
        {
            "type": INPUT_KEYBOARD,
            "wVk": VK_LWIN,
            "wScan": 0,
            "dwFlags": KEYEVENTF_EXTENDEDKEY | KEYEVENTF_KEYUP,
        },
    ]

    # close_window -> Alt+F4
    assert fake.batches[1] == [
        {"type": INPUT_KEYBOARD, "wVk": VK_MENU, "wScan": 0, "dwFlags": 0},
        {"type": INPUT_KEYBOARD, "wVk": 0x73, "wScan": 0, "dwFlags": 0},
        {"type": INPUT_KEYBOARD, "wVk": 0x73, "wScan": 0, "dwFlags": KEYEVENTF_KEYUP},
        {"type": INPUT_KEYBOARD, "wVk": VK_MENU, "wScan": 0, "dwFlags": KEYEVENTF_KEYUP},
    ]

    # fullscreen -> F11
    assert fake.batches[2] == [
        {"type": INPUT_KEYBOARD, "wVk": 0x7A, "wScan": 0, "dwFlags": 0},
        {"type": INPUT_KEYBOARD, "wVk": 0x7A, "wScan": 0, "dwFlags": KEYEVENTF_KEYUP},
    ]

    with pytest.raises(ValueError):
        driver.window_action("minimize_all_unknown")


def test_windows_power_driver_lock_sleep_shutdown_and_errors() -> None:
    calls: list[tuple[str, Any]] = []

    def fake_lock() -> int:
        calls.append(("lock", ()))
        return 1

    def fake_suspend(hibernate: int, force: int, disable_wake: int) -> int:
        calls.append(("sleep", (hibernate, force, disable_wake)))
        return 1

    def fake_run(args: list[str], *, check: bool = False) -> None:
        calls.append(("shutdown", (list(args), check)))

    driver = WindowsPowerDriver(
        lock_workstation=fake_lock,
        set_suspend_state=fake_suspend,
        run_command=fake_run,
    )
    assert isinstance(driver, PowerDriver)

    driver.lock()
    driver.sleep()
    driver.shutdown()

    assert calls == [
        ("lock", ()),
        ("sleep", (0, 1, 0)),
        ("shutdown", (["shutdown", "/s", "/t", "0"], True)),
    ]

    failing_driver = WindowsPowerDriver(
        lock_workstation=lambda: 0,
        set_suspend_state=lambda _h, _f, _d: 0,
        run_command=fake_run,
    )
    with pytest.raises(OSError):
        failing_driver.lock()
    with pytest.raises(OSError):
        failing_driver.sleep()


def test_noop_power_driver_and_factory_implement_power_driver_interface(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    noop = NoopPowerDriver()
    assert isinstance(noop, PowerDriver)
    noop.lock()
    noop.sleep()
    noop.shutdown()

    selected = create_power_driver()
    assert isinstance(selected, PowerDriver)

    # Simulate unknown OS: factory selects NoopPowerDriver and Win32 resolvers guard lazily
    monkeypatch.setattr("universal_remote.drivers.factory.sys.platform", "freebsd14")
    assert isinstance(create_power_driver(), NoopPowerDriver)

    monkeypatch.setattr("universal_remote.drivers.windows_power.sys.platform", "linux")
    unwired = WindowsPowerDriver()
    with pytest.raises(RuntimeError, match="Windows"):
        unwired.lock()
    with pytest.raises(RuntimeError, match="Windows"):
        unwired.sleep()


class _FakeMouseController:
    def __init__(self, events: list[tuple[str, Any]]) -> None:
        self._events = events

    def move(self, dx: int, dy: int) -> None:
        self._events.append(("mouse.move", (dx, dy)))

    def click(self, button: Any, count: int = 1) -> None:
        self._events.append(("mouse.click", (button, count)))

    def press(self, button: Any) -> None:
        self._events.append(("mouse.press", button))

    def release(self, button: Any) -> None:
        self._events.append(("mouse.release", button))

    def scroll(self, dx: float, dy: float) -> None:
        self._events.append(("mouse.scroll", (dx, dy)))


class _FakeKeyboardController:
    def __init__(self, events: list[tuple[str, Any]]) -> None:
        self._events = events

    def type(self, text: str) -> None:
        self._events.append(("kbd.type", text))

    def press(self, key: Any) -> None:
        self._events.append(("kbd.press", key))

    def release(self, key: Any) -> None:
        self._events.append(("kbd.release", key))


class _FakeButton:
    left = "btn.left"
    right = "btn.right"
    middle = "btn.middle"


class _FakeKey:
    backspace = "key.backspace"
    tab = "key.tab"
    enter = "key.enter"
    esc = "key.esc"
    space = "key.space"
    page_up = "key.page_up"
    page_down = "key.page_down"
    end = "key.end"
    home = "key.home"
    left = "key.left"
    up = "key.up"
    right = "key.right"
    down = "key.down"
    insert = "key.insert"
    delete = "key.delete"
    ctrl = "key.ctrl"
    alt = "key.alt"
    shift = "key.shift"
    cmd = "key.cmd"
    media_play_pause = "key.media_play_pause"
    media_next = "key.media_next"
    media_previous = "key.media_previous"
    f1 = "key.f1"
    f2 = "key.f2"
    f3 = "key.f3"
    f4 = "key.f4"
    f5 = "key.f5"
    f6 = "key.f6"
    f7 = "key.f7"
    f8 = "key.f8"
    f9 = "key.f9"
    f10 = "key.f10"
    f11 = "key.f11"
    f12 = "key.f12"


def _make_fake_pynput_backend() -> tuple[list[tuple[str, Any]], Any]:
    events: list[tuple[str, Any]] = []
    backend = SimpleNamespace(
        mouse=_FakeMouseController(events),
        keyboard=_FakeKeyboardController(events),
        button_enum=_FakeButton,
        key_enum=_FakeKey,
    )
    return events, backend


def test_driver_factory_selects_platform_drivers_across_all_targets(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    assert create_input_driver is factory_create_input_driver
    assert create_audio_driver is factory_create_audio_driver
    assert create_power_driver is factory_create_power_driver

    # Mock Windows constructors so this test passes identically on Windows and Linux CI
    class _StubWinInput(NoopInputDriver):
        def __init__(self, seek_mode: str = "arrows") -> None:
            self.seek_mode = seek_mode

    class _StubWinAudio(NoopAudioDriver):
        pass

    class _StubWinPower(NoopPowerDriver):
        pass

    monkeypatch.setattr("universal_remote.drivers.windows.WindowsInputDriver", _StubWinInput)
    monkeypatch.setattr("universal_remote.drivers.windows_audio.WindowsAudioDriver", _StubWinAudio)
    monkeypatch.setattr("universal_remote.drivers.windows_power.WindowsPowerDriver", _StubWinPower)

    win_in = create_input_driver(seek_mode="jl", platform="win32")
    assert isinstance(win_in, _StubWinInput)
    assert win_in.seek_mode == "jl"
    assert isinstance(create_audio_driver(platform="win32"), _StubWinAudio)
    assert isinstance(create_power_driver(platform="win32"), _StubWinPower)

    # macOS ("darwin")
    assert isinstance(create_input_driver(platform="darwin"), MacOSInputDriver)
    assert isinstance(create_audio_driver(platform="darwin"), MacOSAudioDriver)
    assert isinstance(create_power_driver(platform="darwin"), MacOSPowerDriver)

    # Linux ("linux" / "linux2")
    assert isinstance(create_input_driver(platform="linux"), LinuxInputDriver)
    assert isinstance(create_audio_driver(platform="linux"), LinuxAudioDriver)
    assert isinstance(create_power_driver(platform="linux"), LinuxPowerDriver)
    assert isinstance(create_input_driver(platform="linux2"), LinuxInputDriver)

    # Unknown OS -> safe Noop fallbacks
    assert isinstance(create_input_driver(platform="freebsd14"), NoopInputDriver)
    assert isinstance(create_audio_driver(platform="freebsd14"), NoopAudioDriver)
    assert isinstance(create_power_driver(platform="freebsd14"), NoopPowerDriver)


def test_macos_input_driver_lazy_backend_and_actions() -> None:
    events, backend = _make_fake_pynput_backend()
    factory_calls = 0

    def backend_factory() -> Any:
        nonlocal factory_calls
        factory_calls += 1
        return backend

    driver = MacOSInputDriver(seek_mode="jl", backend_factory=backend_factory)
    assert isinstance(driver, InputDriver)
    # Construction and no-op release must not eagerly load pynput
    driver.release_held_keys()
    assert factory_calls == 0

    driver.move_rel(0, 0)
    assert factory_calls == 0

    driver.move_rel(10, -4)
    driver.mouse_button("left", "down")
    driver.scroll(120, -240)
    driver.type_text("hi")
    driver.press_key("c", ["win"])
    driver.media_key("play_pause")
    driver.media_key("seek_fwd")
    driver.window_action("alt_tab_start")
    driver.window_action("alt_tab_next")
    driver.release_held_keys()

    assert factory_calls == 1
    assert ("mouse.move", (10, -4)) in events
    assert ("mouse.press", "btn.left") in events
    assert ("mouse.release", "btn.left") in events
    assert ("mouse.scroll", (1.0, -2.0)) in events
    assert ("kbd.type", "hi") in events
    assert ("kbd.press", "key.cmd") in events
    assert ("kbd.press", "c") in events
    assert ("kbd.press", "key.media_play_pause") in events
    assert ("kbd.press", "l") in events
    # release_held_keys released held Cmd from alt_tab_start
    assert events[-1] == ("kbd.release", "key.cmd")

    with pytest.raises(ValueError):
        driver.press_key("unsupported_key")
    with pytest.raises(ValueError):
        driver.window_action("unknown_action")

    # Missing pynput / Accessibility guidance surfaced clearly on first call
    def failing_factory() -> Any:
        raise RuntimeError("Install optional 'pynput' and grant macOS Accessibility permissions")

    broken = MacOSInputDriver(backend_factory=failing_factory)
    with pytest.raises(RuntimeError, match="Accessibility"):
        broken.move_rel(1, 1)


def test_macos_audio_and_power_drivers_with_mock_cli() -> None:
    audio_cmds: list[list[str]] = []

    def fake_audio_run(args: list[str], **kwargs: Any) -> SimpleNamespace:
        audio_cmds.append(list(args))
        if "get volume settings" in args[-1]:
            return SimpleNamespace(
                stdout="output volume:72, input volume:50, alert volume:100, output muted:true\n",
                returncode=0,
            )
        return SimpleNamespace(stdout="", returncode=0)

    audio = MacOSAudioDriver(run_command=fake_audio_run)
    assert isinstance(audio, AudioDriver)
    assert audio.get_state() == (72, True)
    audio.set_volume(150)
    audio.set_mute(False)
    audio.close()

    assert audio_cmds == [
        ["osascript", "-e", "get volume settings"],
        ["osascript", "-e", "set volume output volume 100"],
        ["osascript", "-e", "set volume output muted false"],
    ]

    # Missing osascript degrades gracefully on get_state() and raises clear RuntimeError on writes
    def missing_tool(args: list[str], **kwargs: Any) -> Any:
        raise FileNotFoundError("osascript not found")

    missing_audio = MacOSAudioDriver(run_command=missing_tool)
    assert missing_audio.get_state() == (0, False)
    with pytest.raises(RuntimeError, match="osascript"):
        missing_audio.set_volume(40)

    power_cmds: list[list[str]] = []

    def fake_power_run(args: list[str], **kwargs: Any) -> SimpleNamespace:
        power_cmds.append(list(args))
        return SimpleNamespace(returncode=0)

    power = MacOSPowerDriver(run_command=fake_power_run)
    assert isinstance(power, PowerDriver)
    power.lock()
    power.sleep()
    power.shutdown()

    assert power_cmds == [
        ["pmset", "displaysleepnow"],
        ["pmset", "sleepnow"],
        ["osascript", "-e", 'tell application "System Events" to shut down'],
    ]

    missing_power = MacOSPowerDriver(run_command=missing_tool)
    with pytest.raises(RuntimeError, match="pmset"):
        missing_power.sleep()


def test_linux_input_driver_lazy_backend_actions_and_wayland_error() -> None:
    events, backend = _make_fake_pynput_backend()
    factory_calls = 0

    def backend_factory() -> Any:
        nonlocal factory_calls
        factory_calls += 1
        return backend

    driver = LinuxInputDriver(seek_mode="arrows", backend_factory=backend_factory)
    assert isinstance(driver, InputDriver)
    driver.release_held_keys()
    assert factory_calls == 0

    driver.move_rel(-6, 12)
    driver.mouse_button("right", "click")
    driver.type_text("linux")
    driver.press_key("enter", ["ctrl"])
    driver.media_key("next")
    driver.media_key("seek_back")
    driver.window_action("alt_tab_start")
    driver.window_action("alt_tab_commit")
    driver.window_action("close_window")
    driver.window_action("fullscreen")

    assert factory_calls == 1
    assert ("mouse.move", (-6, 12)) in events
    assert ("mouse.click", ("btn.right", 1)) in events
    assert ("kbd.type", "linux") in events
    assert ("kbd.press", "key.media_next") in events
    assert ("kbd.press", "key.left") in events
    assert ("kbd.press", "key.alt") in events
    assert ("kbd.release", "key.alt") in events
    assert ("kbd.press", "key.f4") in events
    assert ("kbd.press", "key.f11") in events

    # Missing pynput surfaces actionable Wayland/X11 guidance
    def missing_pynput() -> Any:
        raise RuntimeError("LinuxInputDriver requires 'pynput' under X11 (Wayland restricts input)")

    broken = LinuxInputDriver(backend_factory=missing_pynput)
    with pytest.raises(RuntimeError, match="Wayland"):
        broken.move_rel(2, 2)


def test_linux_audio_pactl_amixer_fallback_and_power_driver() -> None:
    # 1. pactl backend (PulseAudio / PipeWire)
    pactl_cmds: list[list[str]] = []

    def fake_pactl_run(args: list[str], **kwargs: Any) -> SimpleNamespace:
        pactl_cmds.append(list(args))
        if args[:2] == ["pactl", "get-sink-volume"]:
            return SimpleNamespace(
                stdout="Volume: front-left: 42598 / 65% / -11.20 dB, front-right: 42598 / 65%\n",
                returncode=0,
            )
        if args[:2] == ["pactl", "get-sink-mute"]:
            return SimpleNamespace(stdout="Mute: no\n", returncode=0)
        return SimpleNamespace(stdout="", returncode=0)

    pactl_audio = LinuxAudioDriver(
        run_command=fake_pactl_run,
        which=lambda name: "/usr/bin/pactl" if name == "pactl" else None,
    )
    assert pactl_audio.get_state() == (65, False)
    pactl_audio.set_volume(80)
    pactl_audio.set_mute(True)
    pactl_audio.close()

    assert pactl_cmds == [
        ["pactl", "get-sink-volume", "@DEFAULT_SINK@"],
        ["pactl", "get-sink-mute", "@DEFAULT_SINK@"],
        ["pactl", "set-sink-volume", "@DEFAULT_SINK@", "80%"],
        ["pactl", "set-sink-mute", "@DEFAULT_SINK@", "1"],
    ]

    # 2. amixer fallback (ALSA)
    amixer_cmds: list[list[str]] = []

    def fake_amixer_run(args: list[str], **kwargs: Any) -> SimpleNamespace:
        amixer_cmds.append(list(args))
        if args[:2] == ["amixer", "get"]:
            return SimpleNamespace(
                stdout="  Front Left: Playback 29 [45%] [-15.00dB] [off]\n",
                returncode=0,
            )
        return SimpleNamespace(stdout="", returncode=0)

    amixer_audio = LinuxAudioDriver(
        run_command=fake_amixer_run,
        which=lambda name: "/usr/bin/amixer" if name == "amixer" else None,
    )
    assert amixer_audio.get_state() == (45, True)
    amixer_audio.set_volume(30)
    amixer_audio.set_mute(False)

    assert amixer_cmds == [
        ["amixer", "get", "Master"],
        ["amixer", "sset", "Master", "30%"],
        ["amixer", "sset", "Master", "unmute"],
    ]

    # 3. No audio CLI installed -> graceful get_state(), clear error on write
    no_audio = LinuxAudioDriver(which=lambda _name: None)
    assert no_audio.get_state() == (0, False)
    with pytest.raises(RuntimeError, match="pactl"):
        no_audio.set_volume(50)

    # 4. LinuxPowerDriver (loginctl / systemctl)
    power_cmds: list[list[str]] = []

    def fake_power_run(args: list[str], **kwargs: Any) -> SimpleNamespace:
        power_cmds.append(list(args))
        return SimpleNamespace(returncode=0)

    power = LinuxPowerDriver(run_command=fake_power_run)
    assert isinstance(power, PowerDriver)
    power.lock()
    power.sleep()
    power.shutdown()

    assert power_cmds == [
        ["loginctl", "lock-session"],
        ["systemctl", "suspend"],
        ["systemctl", "poweroff"],
    ]

    def missing_bin(args: list[str], **kwargs: Any) -> Any:
        raise FileNotFoundError(f"{args[0]} not found")

    broken_power = LinuxPowerDriver(run_command=missing_bin)
    with pytest.raises(RuntimeError, match="systemctl"):
        broken_power.shutdown()


def test_default_lazy_pynput_missing_errors_for_macos_and_linux(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Block pynput import deterministically regardless of local environment packages
    monkeypatch.setitem(sys.modules, "pynput", None)

    mac = MacOSInputDriver()
    with pytest.raises(RuntimeError, match="Accessibility"):
        mac.move_rel(1, 1)

    linux = LinuxInputDriver()
    with pytest.raises(RuntimeError, match="Wayland"):
        linux.move_rel(1, 1)
