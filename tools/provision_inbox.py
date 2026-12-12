"""Send the device token over USB to an inbox-provision firmware build."""

import argparse
import getpass
import re
import time

import serial


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("port")
    parser.add_argument("origin")
    args = parser.parse_args()

    if not re.fullmatch(r"https://[A-Za-z0-9.-]+(?::[0-9]{1,5})?/?", args.origin):
        parser.error("Use an HTTPS origin without a path or credentials")
    token = getpass.getpass("Device token: ")
    if not re.fullmatch(r"[A-Za-z0-9_-]{43}", token):
        parser.error("Expected a 43-character Base64URL device token")
    value = f"RAUNA-INBOX {args.origin} {token}\n".encode("ascii")
    if len(value) > 312:
        parser.error("The inbox origin is too long")

    device = serial.Serial(baudrate=115200, timeout=0.2, write_timeout=2)
    device.dtr = False
    device.rts = False
    device.port = args.port
    try:
        with device:
            device.reset_input_buffer()
            device.write(value)
            device.flush()
            deadline = time.monotonic() + 10
            while time.monotonic() < deadline:
                response = device.readline(512).strip()
                if response == b"RAUNA-INBOX OK":
                    print("Inbox settings saved. Reboot the device.")
                    return
                if response == b"RAUNA-INBOX ERROR":
                    parser.exit(1, "The device rejected the inbox configuration.\n")
    except serial.SerialException:
        parser.exit(1, "Could not use the USB serial port. Close other serial monitors.\n")
    parser.exit(1, "No response. Check the port and reboot the inbox-provision firmware.\n")


if __name__ == "__main__":
    main()
