# AGENTS.md

# Universal PC Remote Controller — Development Instructions

## 1. Project Overview

Universal PC Remote Controller is a local-network remote control system that allows smartphones to control personal computers through a lightweight mobile-first Progressive Web App (PWA).

The project consists of two main components:

1. **PC Host Agent:** A lightweight Python background application that runs in the system tray, exposes an HTTP/WebSocket server, and executes authorized computer-control commands.
2. **Mobile Controller:** A mobile-first PWA served directly by the PC Host Agent and accessed through a mobile browser, primarily iPhone Safari.

The primary goal of v1 is to provide a responsive, reliable, and secure wireless trackpad, keyboard, media remote, and computer-control interface over local Wi-Fi.

### Primary Platforms

- Controller: iPhone Safari / iOS PWA.
- Secondary controller compatibility: Android and other modern mobile browsers.
- Host: Windows 10/11 (fully verified for v1).
- macOS and Linux: Experimental support through OS-abstracted driver interfaces.

### Project Principles

- Local-first: All v1 communication stays within the local network.
- No cloud dependency or external account requirement.
- Low latency and responsive input handling.
- Security-first pairing and authentication.
- Clear separation between application logic and OS-specific functionality.
- Minimal dependencies and lightweight resource usage.
- Maintainable, testable, and documented architecture.

---

## 2. Required Documentation

Before implementing any feature, read the relevant project documentation.

- `PRD.md`: Product requirements, features, scope, and acceptance criteria.
- `DESIGN.md`: Architecture, UI design, component specifications, and technical decisions.
- `PLAN.md`: Development milestones and implementation order.
- `TASKS.md`: Individual development tasks and completion criteria.

If a required document does not exist, do not invent its contents. Ask for clarification or propose the necessary documentation.

### Documentation Priority

When requirements conflict, follow this priority:

1. Explicit user instructions.
2. `PRD.md` for product requirements and scope.
3. `DESIGN.md` for approved architecture and design decisions.
4. `PLAN.md` for milestone sequencing.
5. `TASKS.md` for task-specific implementation details.
6. `AGENTS.md` for general engineering rules.

If a conflict is discovered, explain it before making architectural changes.

---

## 3. Technology Stack

Use the following technologies unless an explicit architectural decision changes them.

### PC Host Agent

- Python 3.11+
- FastAPI
- Uvicorn
- Pydantic
- pystray
- Pillow
- qrcode
- zeroconf
- ctypes / Win32 SendInput
- pycaw for Windows audio control
- pytest for testing
- Ruff for linting and formatting
- Mypy for optional static type checking

### Mobile Controller

- HTML5
- CSS3
- TypeScript
- Vite
- Progressive Web App (PWA)
- WebSocket API
- Service Worker
- Web App Manifest
- LocalStorage or IndexedDB for saved host profiles and device credentials

Keep the frontend lightweight. Avoid unnecessary frameworks and dependencies.

### Communication

- HTTP for serving the frontend and pairing endpoints.
- WebSocket for real-time control commands and state synchronization.
- JSON-based, versioned protocol.
- Local Wi-Fi / LAN only in v1.

Do not introduce React Native, Expo, a native iOS application, cloud relay services, or remote-access infrastructure into v1 without explicit approval.

---

## 4. Project Architecture

Maintain a strict separation between the PC Host Agent and the Mobile Controller.

### Suggested Project Structure

    IOS-remote-controller/
    |
    |-- desktop-agent/
    |   |-- pyproject.toml
    |   |-- src/
    |   |   |-- remote_agent/
    |   |       |-- main.py
    |   |       |-- config.py
    |   |       |
    |   |       |-- api/
    |   |       |   |-- routes.py
    |   |       |   |-- pairing.py
    |   |       |   |-- websocket.py
    |   |       |
    |   |       |-- core/
    |   |       |   |-- security.py
    |   |       |   |-- protocol.py
    |   |       |   |-- connection_manager.py
    |   |       |
    |   |       |-- services/
    |   |       |   |-- pairing_service.py
    |   |       |   |-- device_service.py
    |   |       |   |-- state_service.py
    |   |       |
    |   |       |-- drivers/
    |   |       |   |-- base.py
    |   |       |   |-- windows/
    |   |       |   |   |-- input.py
    |   |       |   |   |-- audio.py
    |   |       |   |   |-- power.py
    |   |       |   |
    |   |       |   |-- macos/
    |   |       |   |-- linux/
    |   |       |
    |   |       |-- tray/
    |   |       |   |-- app.py
    |   |       |   |-- pairing_window.py
    |   |       |
    |   |       |-- discovery/
    |   |       |   |-- mdns.py
    |   |       |
    |   |       |-- static/
    |   |       |   |-- index.html
    |   |       |   |-- manifest.json
    |   |       |   |-- sw.js
    |   |       |   |-- assets/
    |   |       |
    |   |       |-- tests/
    |   |
    |   |-- README.md
    |
    |-- mobile/
    |   |-- package.json
    |   |-- vite.config.ts
    |   |-- tsconfig.json
    |   |-- public/
    |   |   |-- manifest.json
    |   |   |-- sw.js
    |   |
    |   |-- src/
    |       |-- main.ts
    |       |-- app/
    |       |-- components/
    |       |-- features/
    |       |   |-- trackpad/
    |       |   |-- keyboard/
    |       |   |-- media/
    |       |   |-- power/
    |       |   |-- navigation/
    |       |   |-- pairing/
    |       |
    |       |-- services/
    |       |   |-- websocket.ts
    |       |   |-- connection.ts
    |       |   |-- storage.ts
    |       |
    |       |-- types/
    |       |   |-- protocol.ts
    |       |
    |       |-- styles/
    |
    |-- docs/
    |-- PRD.md
    |-- DESIGN.md
    |-- PLAN.md
    |-- TASKS.md
    |-- AGENTS.md
    |-- README.md
    |-- .gitignore

The structure is a guideline. Small tasks should not introduce unnecessary files or abstractions.

### Architecture Rules

- Keep HTTP routes thin.
- Put business logic in service classes or functions.
- Keep OS-specific operations inside driver implementations.
- Keep WebSocket protocol definitions centralized.
- Keep authentication and pairing logic separate from input execution.
- Keep the frontend independent of Windows-specific implementation details.
- Do not allow frontend code to execute OS commands directly.
- Avoid circular dependencies.
- Avoid unnecessary global mutable state.
- Use dependency injection where appropriate.

---

## 5. Backend Engineering Rules

### Python Standards

- Use Python 3.11+.
- Use type hints for functions, methods, and important variables.
- Follow PEP 8.
- Use Ruff for linting and formatting.
- Use meaningful class, function, and variable names.
- Prefer small functions with a single responsibility.
- Handle expected exceptions explicitly.
- Avoid bare `except` statements.
- Do not silently ignore errors.
- Use asynchronous functions for asynchronous networking operations.
- Keep blocking OS operations off the FastAPI event loop when necessary.

### Configuration

- Centralize application configuration.
- Use environment variables or a configuration file for configurable values.
- Never hardcode authentication secrets.
- Validate configuration during application startup.
- Provide safe default settings.

### Logging

- Use Python's standard `logging` module.
- Include useful information for connection, pairing, authentication, and driver errors.
- Never log authentication tokens, pairing secrets, or sensitive user input.
- Avoid excessive logging on high-frequency pointer events.

---

## 6. OS Driver Architecture

All computer-control functionality must go through OS-abstracted driver interfaces.

Required interfaces:

- `InputDriver`
- `AudioDriver`
- `PowerDriver`

Windows is the primary implementation target for v1.

### InputDriver

Responsible for:

- Mouse movement.
- Left, right, and middle clicks.
- Mouse button down/up.
- Vertical and horizontal scrolling.
- Keyboard input.
- Modifier keys.
- Media keys.
- Window navigation shortcuts.

Windows implementation:

- Use Win32 `SendInput` through Python `ctypes`.
- Avoid PyAutoGUI for high-frequency mouse movement.
- Do not introduce artificial delays in the input hot path.
- Validate key names and supported input operations.
- Batch or efficiently process pointer movement where appropriate.

### AudioDriver

Responsible for:

- Reading current system volume.
- Setting volume levels.
- Reading mute state.
- Setting mute state.
- Reporting volume changes to connected clients.

Windows implementation:

- Use `pycaw` and Windows Core Audio APIs.
- Keep audio operations behind the common interface.
- Synchronize volume and mute state with connected clients.

### PowerDriver

Responsible for:

- Locking the computer.
- Putting the computer to sleep.
- Shutting down the computer.

Safety requirements:

- Sleep and shutdown must require explicit user confirmation.
- Never execute destructive actions directly from an unconfirmed request.
- Validate every requested power operation.
- Never expose arbitrary shell command execution through the WebSocket API.

### Platform Isolation

- Never import Windows-only libraries at the top level of shared modules.
- Select the appropriate driver based on the detected operating system.
- Provide experimental macOS and Linux implementations or documented stubs.
- Unsupported operations must return clear errors.
- Unit tests must use mocked drivers when testing platform-independent logic.

---

## 7. WebSocket Protocol Rules

The WebSocket protocol is a shared contract between the mobile controller and PC host.

All protocol definitions must be versioned and documented.

### Protocol Requirements

- Use JSON messages.
- Include a message type identifier.
- Validate incoming message structures.
- Reject unsupported protocol versions.
- Reject unknown commands.
- Authenticate connections before accepting control messages.
- Never execute unauthenticated commands.
- Keep message payloads small.
- Avoid unnecessary allocations and processing in the pointer movement hot path.

### Initial Message Types

Client to host:

- `auth`
- `m_move`
- `m_btn`
- `m_scroll`
- `k_text`
- `k_key`
- `media`
- `vol_set`
- `power`
- `ping`

Host to client:

- `state`
- `pong`
- Connection and error notifications.

### Real-Time Performance

- Target approximately 60Hz pointer event batching.
- Batch pointer deltas using `requestAnimationFrame`.
- Avoid synchronous blocking operations in the WebSocket event loop.
- Use efficient Win32 input injection.
- Keep connection and latency monitoring lightweight.
- Measure actual latency instead of assuming performance.

Target median LAN input latency: under 30 ms.

Do not claim the target is achieved until measured on actual hardware.

---

## 8. Frontend Engineering Rules

### TypeScript Standards

- Use TypeScript strict mode.
- Avoid `any`.
- Define interfaces and types for protocol messages.
- Keep WebSocket communication inside dedicated services.
- Separate UI components from business logic.
- Avoid duplicating connection state.
- Use reusable components where they provide real value.
- Handle loading, disconnected, reconnecting, and error states.

### Mobile-First Design

The primary UI target is iPhone Safari.

Design requirements:

- Responsive layouts.
- One-handed thumb accessibility.
- Large touch targets.
- Clear visual feedback.
- Minimal unnecessary animations.
- Support portrait orientation.
- Handle safe areas and notches.
- Maintain a consistent connection indicator.
- Avoid accidental browser navigation or zoom during trackpad interaction.

### Trackpad Requirements

- Use Pointer Events or an appropriate touch-event implementation.
- Use `touch-action: none` on the trackpad surface.
- Prevent unintended scrolling and zooming.
- Support one-finger relative cursor movement.
- Support one-finger tap for left-click.
- Support two-finger tap for right-click.
- Support two-finger scrolling.
- Support drag-and-drop.
- Make cursor sensitivity configurable.

### PWA Requirements

- Provide a valid Web App Manifest.
- Implement a Service Worker.
- Cache the frontend application shell.
- Support Add to Home Screen on iOS where available.
- Handle standalone display mode.
- Persist saved host profiles.
- Do not assume the Service Worker can keep WebSocket connections alive in the background.

### Connection Management

- Automatically reconnect after temporary network interruption.
- Use exponential backoff.
- Provide visible connection status.
- Prevent duplicate WebSocket connections.
- Close old connections when switching hosts.
- Restore the last active host when possible.

---

## 9. Pairing and Security Requirements

Security is mandatory, not optional.

### Pairing

- Support QR code pairing.
- Support a 6-digit PIN fallback.
- PINs must expire after 2 minutes.
- Rate-limit failed PIN attempts.
- Pairing codes must be one-time use.
- Issue a unique persistent token for each paired device.
- Store host-side tokens securely.
- Store client-side credentials using the safest practical browser storage available.
- Never expose tokens in URLs, logs, or error messages.

### Authentication

- Authenticate every WebSocket connection.
- Reject unauthenticated sockets immediately.
- Validate every control message.
- Use per-device authorization.
- Support immediate device revocation.
- Disconnect revoked devices.
- Never trust client-provided host names or permissions.

### Network Security

- Bind the server only to appropriate private LAN interfaces.
- Do not expose the control server to the public internet.
- Do not implement cloud relay functionality in v1.
- Never accept arbitrary command execution.
- Validate and limit all incoming payloads.
- Document the HTTP/WS LAN security tradeoffs.
- Keep optional trusted TLS/WSS configuration separate from default LAN mode.

### Power Action Protection

- Require explicit confirmation for sleep and shutdown.
- Never let an unauthenticated client execute power commands.
- Validate power commands against a fixed allowlist.

---

## 10. Testing Requirements

Use pytest for backend testing.

Test important functionality before marking a task complete.

### Backend Tests

Cover:

- Application startup.
- API endpoints.
- WebSocket connections.
- Authentication.
- Invalid tokens.
- Pairing PIN expiration.
- PIN attempt rate limiting.
- Token issuance.
- Device revocation.
- Driver behavior.
- Unsupported platforms.
- Power-action validation.
- State synchronization.
- Connection management.

### Frontend Tests

Where appropriate, test:

- WebSocket connection and reconnection.
- Protocol message serialization.
- Trackpad gesture handling.
- Host profile storage.
- Multiple-host switching.
- Power confirmation behavior.
- Connection status updates.

### Integration Tests

Verify:

- iPhone Safari connects to the Windows host.
- Cursor movement works.
- Mouse clicks work.
- Scrolling works.
- Keyboard input works.
- Media controls work.
- Volume changes synchronize.
- Revoked devices cannot reconnect.
- Auto-reconnect works after temporary Wi-Fi interruption.

### Hardware Verification

Do not claim that iOS Safari, Windows drivers, macOS, or Linux work correctly based only on mocked tests.

Distinguish clearly between:

- Unit tested.
- Integration tested.
- Hardware verified.
- Experimental.
- Not implemented.

---

## 11. Performance and Resource Requirements

Keep the application lightweight.

Targets:

- Median LAN input latency: under 30 ms.
- Auto-reconnect: under 3 seconds after returning from a brief interruption.
- Idle CPU usage: under 2%.
- Windows memory usage: under 80 MB.
- Smooth pointer movement at approximately 60Hz.
- No unnecessary background polling.

Performance optimization must be based on measurement.

Do not sacrifice authentication, validation, or reliability to achieve latency targets.

---

## 12. System Tray Requirements

The PC Host Agent must run in the background with a system tray icon.

The tray interface should provide:

- Server running/stopped status.
- LAN address.
- Connected device count.
- Show Pairing QR / PIN.
- Manage paired devices.
- Quit application.

Requirements:

- Keep the tray UI responsive.
- Do not block the tray event loop.
- Handle application shutdown gracefully.
- Stop the HTTP/WebSocket server when quitting.
- Clean up Zeroconf advertisements.
- Close active client connections.
- Do not terminate unexpectedly during normal network interruptions.

---

## 13. Development Workflow

Follow this workflow for every task.

1. Read the relevant project documentation.
2. Inspect the existing project structure.
3. Identify the affected components and dependencies.
4. Explain the proposed implementation.
5. Implement the smallest complete solution.
6. Add or update tests.
7. Run relevant tests.
8. Run linting and formatting.
9. Update documentation when architecture or behavior changes.
10. Summarize files changed, tests performed, and remaining issues.

### Important Rules

- Do not implement multiple unrelated features in one task.
- Do not skip tests.
- Do not silently change architecture.
- Do not introduce dependencies without justification.
- Do not rewrite working code without a clear reason.
- Do not mark incomplete features as complete.
- Do not delete existing user code or files without permission.
- Ask for clarification when requirements are ambiguous.
- Prefer simple and maintainable implementations over premature abstraction.

---

## 14. Git and Code Quality

Use meaningful commit messages.

Suggested format:

- `feat: add websocket connection manager`
- `feat: implement windows input driver`
- `feat: add trackpad gesture handling`
- `fix: handle websocket reconnect failures`
- `test: add pairing authentication tests`
- `docs: update development setup`

Before committing:

- Run backend tests.
- Run frontend tests when applicable.
- Run Ruff.
- Run TypeScript checks.
- Check that secrets and local configuration files are not committed.

Never commit:

- Device authentication tokens.
- Pairing secrets.
- Private keys.
- Local `.env` files containing secrets.
- User-specific device profiles.
- Virtual environments.
- Node modules.
- Build artifacts unless explicitly required.
- Add a dependency without asking 
- Modify tests to make them pass 
- Commit secrets

---

## 15. MVP Scope Protection

The v1 implementation must focus on the requirements defined in `PRD.md`.

### In Scope

- Windows system tray host agent.
- LAN HTTP and WebSocket server.
- QR code and PIN pairing.
- Persistent device authentication.
- Device revocation.
- mDNS / `.local` hostname advertisement.
- Multi-touch trackpad.
- Keyboard input.
- Media controls.
- Audio volume and mute synchronization.
- Window navigation shortcuts.
- D-pad.
- Lock, sleep, and shutdown with confirmation.
- Multiple saved PC profiles.
- PWA installation and offline application-shell caching.
- Auto-reconnection.
- Experimental macOS and Linux driver abstractions.

### Out of Scope for v1

Do not implement these without explicit approval:

- Remote desktop or live screen mirroring.
- File transfer.
- Remote file browsing.
- Clipboard synchronization.
- Cloud relay.
- Internet-based remote access.
- User accounts.
- Custom macro/layout builder.
- Virtual gamepad.
- Native iOS application.
- Bluetooth HID.
- Fully verified macOS or Linux drivers.

---

## 16. Definition of Done

A task is complete only when:

- The implementation meets its stated requirements.
- Code follows the project architecture.
- Input validation and error handling are implemented.
- Relevant tests pass.
- Linting and type checks pass where applicable.
- Documentation is updated when necessary.
- No unrelated functionality is broken.
- Known limitations are documented.

The v1 MVP is complete only when the acceptance criteria in `PRD.md` are verified on real Windows hardware and an actual iPhone using Safari or an installed PWA.

---

## 17. Instructions for AI Coding Agents

When working on this project:

- Act as a careful software engineer and mentor.
- Explain important architectural decisions before making significant changes.
- Prefer step-by-step implementation.
- Provide complete, runnable code when asked to implement a feature.
- Explain commands and dependencies clearly.
- Avoid assuming the developer already understands advanced networking or OS APIs.
- Do not fabricate test results.
- Clearly identify any unverified platform-specific behavior.
- Respect the existing architecture and documentation.
- Keep the PRD as the source of truth for product requirements.

**Primary objective:** Build a secure, low-latency, maintainable, local-first PC remote controller that works reliably from an iPhone browser to a Windows computer over Wi-Fi.