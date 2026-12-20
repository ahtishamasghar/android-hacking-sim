#!/usr/bin/env python3
import argparse
import json
import sys
import time
import urllib.error
import urllib.request


def send_request(ip: str, port: int, path: str, method: str = "POST", payload: dict | None = None, timeout: float = 3.0) -> dict:
    url = f"http://{ip}:{port}{path}"
    data = None
    headers = {"Accept": "application/json"}

    if payload is not None:
        data = json.dumps(payload).encode("utf-8")
        headers["Content-Type"] = "application/json"

    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8", errors="replace").strip()
            try:
                return json.loads(raw) if raw else {"ok": True}
            except json.JSONDecodeError:
                return {"ok": True, "raw": raw}
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", errors="replace").strip()
        return {"ok": False, "error": f"HTTP {exc.code}", "detail": body}
    except urllib.error.URLError as exc:
        return {"ok": False, "error": "connection_failed", "detail": str(exc.reason)}
    except Exception as exc:
        return {"ok": False, "error": "unexpected_error", "detail": str(exc)}


def stop_remote(ip: str, port: int) -> None:
    res = send_request(ip, port, "/stop", method="POST")
    print("\nSent /stop to device:", json.dumps(res))


def watch_status(ip: str, port: int, interval: float = 0.25) -> None:
    print(f"Watching http://{ip}:{port}/status (Ctrl+C stops simulation & exits)...")
    try:
        while True:
            st = send_request(ip, port, "/status", method="GET")
            print(f"\r{json.dumps(st)}", end="", flush=True)
            time.sleep(interval)
    except KeyboardInterrupt:
        stop_remote(ip, port)


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Wi-Fi controller for Android shell LocalControlServer on port 8080."
    )
    parser.add_argument("ip", help="Phone IPv4 address on Wi-Fi")
    parser.add_argument("--port", type=int, default=8080, help="Server port (default: 8080)")

    sub = parser.add_subparsers(dest="command", required=True)

    start_p = sub.add_parser("start", help="Start brute-force simulation")
    start_p.add_argument("--delay", type=int, default=30, help="Delay between attempts in ms (default: 30)")
    start_p.add_argument("--watch", action="store_true", help="Stream live /status while running")

    sub.add_parser("stop", help="Stop active simulation")
    sub.add_parser("lock", help="Lock the device screen")
    sub.add_parser("no-timer", help="Disable 5-attempt lockout timer")
    sub.add_parser("yes-timer", help="Enable 5-attempt lockout timer")

    status_p = sub.add_parser("status", help="Query current lock/simulation status")
    status_p.add_argument("--watch", action="store_true", help="Continuously poll /status")
    status_p.add_argument("--interval", type=float, default=0.25, help="Poll interval in seconds")

    args = parser.parse_args()

    try:
        if args.command == "start":
            res = send_request(args.ip, args.port, "/start", method="POST", payload={"delayMs": args.delay})
            print(json.dumps(res, indent=2))
            if res.get("ok") and args.watch:
                time.sleep(0.15)
                watch_status(args.ip, args.port)
        elif args.command == "stop":
            print(json.dumps(send_request(args.ip, args.port, "/stop", method="POST"), indent=2))
        elif args.command == "lock":
            print(json.dumps(send_request(args.ip, args.port, "/lock", method="POST"), indent=2))
        elif args.command == "no-timer":
            print(json.dumps(send_request(args.ip, args.port, "/no-timer", method="POST"), indent=2))
        elif args.command == "yes-timer":
            print(json.dumps(send_request(args.ip, args.port, "/yes-timer", method="POST"), indent=2))
        elif args.command == "status":
            if args.watch:
                watch_status(args.ip, args.port, interval=args.interval)
            else:
                print(json.dumps(send_request(args.ip, args.port, "/status", method="GET"), indent=2))
    except KeyboardInterrupt:
        stop_remote(args.ip, args.port)


if __name__ == "__main__":
    if len(sys.argv) == 1:
        sys.exit(1)
    main()
