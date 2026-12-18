import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import { upsertHost, type SavedHost } from "../services/hostStore";
import {
  claimPairing,
  normalizeHostAddress,
  savedHostFromPairResponse,
} from "../services/pairingApi";

const DEFAULT_DEVICE_NAME = "iPhone";
const PIN_LENGTH = 6;

export interface PairScreenProps {
  onPaired: (host: SavedHost) => void;
  onCancel?: () => void;
  initialHostAddress?: string;
  notice?: string | null;
  fetchImpl?: typeof fetch;
}

export function hasPairQueryParam(search: string = window.location.search): boolean {
  const params = new URLSearchParams(search);
  const code = params.get("pair");
  return code !== null && code.trim().length > 0;
}

function consumePairCodeFromUrl(): string | null {
  const url = new URL(window.location.href);
  const raw = url.searchParams.get("pair");
  if (!raw || raw.trim().length === 0) {
    return null;
  }

  const code = raw.trim();
  url.searchParams.delete("pair");
  const nextUrl = `${url.pathname}${url.search}${url.hash}`;
  window.history.replaceState(null, "", nextUrl);
  return code;
}

export function PairScreen({
  onPaired,
  onCancel,
  initialHostAddress = "",
  notice = null,
  fetchImpl,
}: PairScreenProps) {
  const [hostAddress, setHostAddress] = useState(initialHostAddress);
  const [pin, setPin] = useState("");
  const [deviceName, setDeviceName] = useState(DEFAULT_DEVICE_NAME);
  const [submitting, setSubmitting] = useState(false);
  const [autoClaiming, setAutoClaiming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lockoutSec, setLockoutSec] = useState(0);

  const autoClaimStartedRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (lockoutSec <= 0) {
      return;
    }

    const timer = globalThis.setInterval(() => {
      setLockoutSec((current) => (current <= 1 ? 0 : current - 1));
    }, 1000);

    return () => {
      globalThis.clearInterval(timer);
    };
  }, [lockoutSec > 0]);

  const executeClaim = useCallback(
    async (
      credential: string,
      mode: "pin" | "qr",
      name: string,
      rawHostAddress: string = "",
    ) => {
      const cleanedName = name.trim() || DEFAULT_DEVICE_NAME;
      const trimmedHost = rawHostAddress.trim();
      let baseUrl: string | undefined;

      if (trimmedHost.length > 0) {
        const normalized = normalizeHostAddress(trimmedHost);
        if (normalized === null) {
          setError(
            "Invalid host address. Enter a hostname or IP (e.g. my-pc.local:8765).",
          );
          return;
        }
        baseUrl = normalized;
      }

      setError(null);
      if (mode === "qr") {
        setAutoClaiming(true);
      } else {
        setSubmitting(true);
      }

      const outcome = await claimPairing(
        {
          credential,
          mode,
          device_name: cleanedName,
        },
        { baseUrl, fetchImpl },
      );

      if (!mountedRef.current) {
        return;
      }

      setSubmitting(false);
      setAutoClaiming(false);

      if (outcome.ok) {
        const saved = savedHostFromPairResponse(outcome.data);
        upsertHost(saved);
        onPaired(saved);
        return;
      }

      if (outcome.reason === "rate_limited") {
        setLockoutSec(outcome.retryAfterSec);
        setError(outcome.detail);
        return;
      }

      setError(outcome.detail);
    },
    [fetchImpl, onPaired],
  );

  useEffect(() => {
    if (autoClaimStartedRef.current) {
      return;
    }
    const qrCode = consumePairCodeFromUrl();
    if (!qrCode) {
      return;
    }
    autoClaimStartedRef.current = true;
    void executeClaim(qrCode, "qr", DEFAULT_DEVICE_NAME);
  }, [executeClaim]);

  const handleHostAddressInput = useCallback((event: Event) => {
    const target = event.currentTarget as HTMLInputElement;
    setHostAddress(target.value);
  }, []);

  const handlePinInput = useCallback((event: Event) => {
    const target = event.currentTarget as HTMLInputElement;
    const digitsOnly = target.value.replace(/\D/g, "").slice(0, PIN_LENGTH);
    setPin(digitsOnly);
  }, []);

  const handleNameInput = useCallback((event: Event) => {
    const target = event.currentTarget as HTMLInputElement;
    setDeviceName(target.value);
  }, []);

  const handleSubmit = useCallback(
    (event: Event) => {
      event.preventDefault();
      if (submitting || autoClaiming || lockoutSec > 0 || pin.length !== PIN_LENGTH) {
        return;
      }
      void executeClaim(pin, "pin", deviceName, hostAddress);
    },
    [
      autoClaiming,
      deviceName,
      executeClaim,
      hostAddress,
      lockoutSec,
      pin,
      submitting,
    ],
  );

  const isDisabled =
    submitting || autoClaiming || lockoutSec > 0 || pin.length !== PIN_LENGTH;

  return (
    <div class="pair-screen" data-testid="pair-screen">
      <section class="pair-card" aria-label="Pair with host PC">
        <div class="pair-header">
          <h1 class="pair-title">Pair with PC</h1>
          <p class="pair-subtitle">
            Enter the 6-digit PIN shown on your Windows host to connect over local Wi-Fi.
          </p>
        </div>

        {notice && !error && (
          <div class="notice-banner" role="status">
            {notice}
          </div>
        )}

        {autoClaiming && (
          <div class="notice-banner" role="status">
            Pairing via QR link...
          </div>
        )}

        {lockoutSec > 0 && (
          <div class="error-banner" role="alert" data-testid="lockout-banner">
            Too many failed attempts. Try again in {lockoutSec}s.
          </div>
        )}

        {error && lockoutSec <= 0 && (
          <div class="error-banner" role="alert">
            {error}
          </div>
        )}

        <form class="pair-form" onSubmit={handleSubmit} noValidate>
          <label class="field-group">
            <span class="field-label">Host Address (Optional)</span>
            <input
              type="text"
              name="hostAddress"
              data-testid="host-address-input"
              class="field-input"
              autoCapitalize="none"
              autoCorrect="off"
              spellcheck={false}
              placeholder="my-pc.local:8765 or 192.168.x.x:8765"
              value={hostAddress}
              onInput={handleHostAddressInput}
              disabled={autoClaiming || submitting}
            />
          </label>

          <label class="field-group">
            <span class="field-label">6-Digit PIN</span>
            <input
              type="text"
              name="pin"
              class="field-input field-input--pin"
              inputMode="numeric"
              pattern="[0-9]*"
              autoComplete="one-time-code"
              maxLength={PIN_LENGTH}
              placeholder="000000"
              value={pin}
              onInput={handlePinInput}
              disabled={autoClaiming || submitting}
              required
            />
          </label>

          <label class="field-group">
            <span class="field-label">Device Name</span>
            <input
              type="text"
              name="deviceName"
              class="field-input"
              maxLength={64}
              placeholder={DEFAULT_DEVICE_NAME}
              value={deviceName}
              onInput={handleNameInput}
              disabled={autoClaiming || submitting}
            />
          </label>

          <div class="pair-actions">
            <button
              type="submit"
              class="btn btn-primary"
              disabled={isDisabled}
            >
              {lockoutSec > 0
                ? `Locked (${lockoutSec}s)`
                : submitting
                  ? "Pairing..."
                  : "Pair Device"}
            </button>

            {onCancel && (
              <button
                type="button"
                class="btn btn-secondary"
                data-testid="pair-cancel-btn"
                disabled={autoClaiming || submitting}
                onClick={onCancel}
              >
                Cancel
              </button>
            )}
          </div>
        </form>
      </section>
    </div>
  );
}
